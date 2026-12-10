"""El estado del archivador, sin SQLite.

`archivo.py` llevaba su contabilidad en `archivo.sqlite`: cinco tablas con los
cursos, sus codigos, la huella de cada archivo visto, las versiones y su
procedencia, mas la cache de vistas previas que agregaba `catalogo.py`. Era la
unica SQLite que quedaba en el proyecto y la regla del repositorio es un solo
motor.

Moverla a Postgres tal cual no servia. El contenedor que corre este ETL tiene
`network_mode: none` justamente porque toca material sin filtrar y no debe
tener a donde mandarlo, y su bucle hace un alta por item cada 60 s: sobre HTTP
serian miles de peticiones por vuelta.

Asi que aqui no hay base de datos. Es contabilidad de proceso —a que archivo ya
le vi la huella, que version ya archive— sobre unos miles de registros, y eso
cabe en memoria de sobra. Se persiste como un unico JSON con su version de
formato declarada, escrito de forma atomica al cerrar cada ciclo, que es cuando
antes iba el `commit`.

Lo que si es consultable sigue estando en Postgres: `publish()` deja
`catalogo.json` ya filtrado en el volumen compartido y `datos/cargar_indice.py`
lo carga en el indice. Ese reparto no cambia.
"""

import json
import os
import tempfile
from pathlib import Path

FORMATO = 1


def _escribir_atomico(ruta: Path, texto: str) -> None:
    """Deja el archivo completo o no lo deja. Un corte a mitad de escritura no
    puede dejar un estado truncado que la vuelta siguiente lea como bueno."""
    ruta.parent.mkdir(parents=True, exist_ok=True)
    handle, temporal = tempfile.mkstemp(dir=ruta.parent, prefix=ruta.name, suffix=".tmp")
    try:
        with os.fdopen(handle, "w", encoding="utf-8") as archivo:
            archivo.write(texto)
            archivo.flush()
            os.fsync(archivo.fileno())
        os.replace(temporal, ruta)
    except BaseException:
        Path(temporal).unlink(missing_ok=True)
        raise


class Estado:
    """Lo que antes eran las cinco tablas de `archivo.sqlite` mas `previews`.

    El orden de insercion importa y por eso son dict y no otra cosa: el catalogo
    recorre las versiones en el orden en que se archivaron, que es lo que antes
    daba el `ORDER BY v.rowid`.
    """

    def __init__(self, ruta: Path):
        self.ruta = Path(ruta)
        self.cursos: dict[str, dict] = {}          # id -> {titulo, semestre}
        self.codigos: dict[str, str] = {}          # id -> codigo del curso
        self.archivos: dict[str, dict] = {}        # ruta -> {huella, digest}
        self.versiones: dict[tuple, dict] = {}     # (item, version) -> campos
        self.procedencia: dict[tuple, dict] = {}   # (item, version) -> {origen, vinculado}
        self.vistas: dict[tuple, dict] = {}        # (digest, extension) -> vista previa
        self._guardado = None

    # ---------------------------------------------------------- persistencia

    def cargar(self) -> "Estado":
        """Lee el estado del disco. Un archivo de otro formato se descarta entero.

        Descartarlo no pierde nada irrecuperable: el ETL vuelve a recorrer los
        vaults y reconstruye la contabilidad; lo que cuesta es una vuelta mas
        lenta, no los datos, porque los blobs estan en disco por su SHA-256.
        """
        if not self.ruta.is_file():
            return self
        try:
            crudo = json.loads(self.ruta.read_text(encoding="utf-8"))
        except (OSError, ValueError):
            return self
        if not isinstance(crudo, dict) or crudo.get("formato") != FORMATO:
            return self
        self.cursos = {k: v for k, v in crudo.get("cursos", {}).items() if isinstance(v, dict)}
        self.codigos = {k: v for k, v in crudo.get("codigos", {}).items() if isinstance(v, str)}
        self.archivos = {k: v for k, v in crudo.get("archivos", {}).items() if isinstance(v, dict)}
        for fila in crudo.get("versiones", []):
            self.versiones[(fila["item"], fila["version"])] = fila["campos"]
        for fila in crudo.get("procedencia", []):
            self.procedencia[(fila["item"], fila["version"])] = fila["campos"]
        for fila in crudo.get("vistas", []):
            self.vistas[(fila["digest"], fila["extension"])] = fila["campos"]
        self._guardado = self._instantanea()
        return self

    def _instantanea(self) -> str:
        return json.dumps({
            "formato": FORMATO,
            "cursos": self.cursos,
            "codigos": self.codigos,
            "archivos": self.archivos,
            "versiones": [{"item": i, "version": v, "campos": c}
                          for (i, v), c in self.versiones.items()],
            "procedencia": [{"item": i, "version": v, "campos": c}
                            for (i, v), c in self.procedencia.items()],
            "vistas": [{"digest": d, "extension": e, "campos": c}
                       for (d, e), c in self.vistas.items()],
        }, ensure_ascii=False, separators=(",", ":"))

    def guardar(self) -> bool:
        """Escribe si algo cambio. Devuelve si hubo escritura."""
        instantanea = self._instantanea()
        if instantanea == self._guardado:
            return False
        _escribir_atomico(self.ruta, instantanea)
        self._guardado = instantanea
        return True

    # ------------------------------------------------------------- escritura

    def guardar_curso(self, course_id, titulo, semestre, solo_si_falta=False):
        """`INSERT OR REPLACE` y `INSERT OR IGNORE` de la tabla `courses`."""
        if solo_si_falta and course_id in self.cursos:
            return
        self.cursos[course_id] = {"titulo": titulo, "semestre": semestre}

    def guardar_codigo(self, course_id, codigo):
        self.codigos[course_id] = codigo

    def huella_archivo(self, ruta, huella):
        """Lo que preguntaba `SELECT digest FROM files WHERE path=? AND stamp=?`."""
        visto = self.archivos.get(str(ruta))
        return visto["digest"] if visto and visto.get("huella") == huella else None

    def guardar_archivo(self, ruta, huella, digest):
        self.archivos[str(ruta)] = {"huella": huella, "digest": digest}

    def guardar_version(self, item, version, campos):
        """`INSERT OR IGNORE`: la primera vez manda y el orden queda fijo."""
        self.versiones.setdefault((item, version), campos)

    def guardar_procedencia(self, item, version, origen, vinculado):
        """El upsert con `max(linked_assignment)`: una vez vinculada, vinculada."""
        previa = self.procedencia.get((item, version))
        if previa is None:
            self.procedencia[(item, version)] = {"origen": origen, "vinculado": bool(vinculado)}
        else:
            previa["vinculado"] = bool(previa.get("vinculado")) or bool(vinculado)

    # -------------------------------------------------------------- consulta

    def version(self, item, version):
        """`SELECT body, attachment, extension FROM versions WHERE item=? AND version=?`."""
        return self.versiones.get((item, version))

    def recorrer_versiones(self, con_procedencia=False):
        """El JOIN que hacia `catalogo.py`.

        Equivale a:
            FROM versions v JOIN courses c ON c.id=v.course
            LEFT JOIN course_codes cc ON cc.id=c.id
            [JOIN provenance p ON p.item=v.item AND p.version=v.version]
            ORDER BY v.rowid

        El JOIN con `courses` es interno, asi que una version cuyo curso no se
        archivo no sale; el de `course_codes` es externo y da cadena vacia. Con
        `con_procedencia` el de `provenance` tambien es interno.
        """
        for (item, version), campos in self.versiones.items():
            curso = self.cursos.get(campos["course"])
            if curso is None:
                continue
            procedencia = self.procedencia.get((item, version))
            if con_procedencia and procedencia is None:
                continue
            yield {
                "item": item,
                "version": version,
                **campos,
                "course_title": curso["titulo"],
                "term": curso["semestre"],
                "course_code": self.codigos.get(campos["course"], ""),
                "linked": bool(procedencia["vinculado"]) if procedencia else False,
            }

    def listar(self):
        """`SELECT item, version, title FROM versions ORDER BY course, item, rowid`."""
        filas = [(campos["course"], item, version, campos["title"])
                 for (item, version), campos in self.versiones.items()]
        orden = {clave: n for n, clave in enumerate(self.versiones)}
        filas.sort(key=lambda f: (f[0], f[1], orden[(f[1], f[2])]))
        return [(item, version, title) for _, item, version, title in filas]

    # ---------------------------------------------------------------- conteos

    def conteos(self):
        """Cursos, recursos distintos y versiones totales."""
        return (len(self.cursos),
                len({item for item, _ in self.versiones}),
                len(self.versiones))

    # --------------------------------------------------------- vistas previas

    def vista(self, digest, extension):
        return self.vistas.get((digest, extension))

    def guardar_vista(self, digest, extension, revision, formato, nombre, resumen):
        self.vistas[(digest, extension)] = {
            "revision": revision, "formato": formato, "nombre": nombre, "resumen": resumen,
        }
