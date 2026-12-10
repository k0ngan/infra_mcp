import hashlib
import json
import re
import subprocess
import unicodedata
import zipfile
from pathlib import Path
from xml.etree.ElementTree import ParseError

from visores import FORMATS, preview


SUBJECTS = {
    "FISC8040": ("Electromagnetismo", r"electromagnetismo"),
    "INFB6075": ("Visualización de Datos", r"visualizacion de datos"),
    "INFB6065": ("Sistemas de Bases de Datos", r"sistemas? de bases? de datos"),
    "INFB6074": ("Infraestructura para Ciencia de Datos", r"infraestructura para ciencia de datos"),
    "MATC8050": ("Métodos Numéricos Clásicos", r"metodos? numericos? clasicos?"),
    "MATC0006": ("Cálculo en Varias Variables", r"calculo en varias variables"),
    "MATC8041": ("Cálculo Avanzado", r"calculo avanzado"),
    "MATC8030": ("Álgebra Superior", r"algebra superior"),
    "MATC8010": ("Taller de Matemáticas", r"taller de matematicas?"),
    "GLF": ("Grafos y Lenguajes Formales", r"grafos y lenguajes formales"),
    "INFB6063": ("Procesamiento Digital de la Información", r"procesamiento digital de la informacion"),
}
LOCAL_SOURCES = (
    ("Actividades_Base_de_Datos_2026-2", "INFB6065", "2026-2"),
    ("Actividades_Visualizacion_de_Datos_2026-2", "INFB6075", "2026-2"),
    ("base de datos/SBD - Laboratorio 1.md", "INFB6065", "2026-2"),
    ("repaso", "GLF", ""),
    ("pddi", "INFB6063", "2026-1"),
    ("guia-1", "INFB6074", "2026-2"),
    ("guia-2", "INFB6074", "2026-2"),
    ("Estudio 2026-2/01 - Metodos Numericos - Guia de estudio.md", "MATC8050", "2026-2"),
    ("Estudio 2026-2/02 - Electromagnetismo - Guia de estudio.md", "FISC8040", "2026-2"),
    ("Estudio 2026-2/03 - Calculo - Guia de estudio.md", "MATC0006", "2026-2"),
)
SKIP_DIRECTORIES = {"entregas", "trabajo_final", "solucion_personal", "data", "resultado", "secretos", "node_modules"}
PRIVATE_TITLE = re.compile(
    r"\b(?:calificaciones|notas\s*(?:controles|alumnos|estudiantes|pruebas?|examen|finales|con\s+correos)|"
    r"reporte\s+de\s+notas|acta\s+de\s+notas|nomina|asistencia|lista\s+(?:de\s+)?(?:alumnos|estudiantes)|"
    r"correos|contrasen[ao]s?|credenciales|canvas[_ -]?session|api[_ -]?keys?|secretos|salas?\s+pruebas)\b"
)
SECRET = re.compile(
    r"-----BEGIN [A-Z ]*PRIVATE KEY-----|\b(?:canvas_session|client_secret|api_key|access_token|"
    r"db_password|database_password)\s*[:=]\s*[\"']?[^\s\"'<>{}]{8,}|"
    r"\b(?:sk-[a-zA-Z0-9_-]{20,}|ghp_[a-zA-Z0-9]{25,}|eyJ[a-zA-Z0-9_-]+\.eyJ[a-zA-Z0-9_-]+\.[a-zA-Z0-9_-]+)\b",
    re.I,
)
EMAIL = re.compile(r"[\w.+-]+@[\w.-]+\.[a-z]{2,}", re.I)
RUT = re.compile(r"\b\d{1,2}\.\d{3}\.\d{3}-[0-9kK]\b")
TYPE_LABELS = {"tarea": "Actividad", "pagina": "Página de curso", "modulo": "Módulo"}
ASSIGNMENT_TITLE = re.compile(r"\b(?:tareas?|instrucciones de entrega|trabajo (?:final|practico))\b")
STUDENT_TITLE = re.compile(
    r"\b(?:submissions?|entregas? (?:personales?|de (?:alumnos?|estudiantes?))|mi entrega|"
    r"respuestas? de (?:alumnos?|estudiantes?)|solucion personal|calificacion individual)\b"
)
PREVIEW_REVISION = 2


def normalize(text):
    return "".join(ch for ch in unicodedata.normalize("NFKD", text).lower() if not unicodedata.combining(ch))


def course_info(title, term, code=""):
    text = normalize(title.replace("_", " "))
    official = re.search(r"\b[A-Z]{4}[ -]?\d{3,5}\b", (code or title).upper())
    key_code = re.sub(r"[ -]", "", official.group()) if official else ""
    for key, (label, pattern) in SUBJECTS.items():
        if key == key_code or key.lower() in text or re.search(pattern, text):
            break
    else:
        short = title.rsplit(":", 1)[-1].strip() or title.strip()
        label = short.title() if short.isupper() else short
        key = key_code or re.sub(r"[^a-z0-9]+", "-", normalize(label)).strip("-")
    date = re.search(r"\b(20\d{2})[-_ ]0?([12])\b", term) or re.search(r"\b(20\d{2})[-_ ]0?([12])\b", title)
    return key, label, f"{date[1]}-{date[2]}" if date else ""


def public_title(title):
    return bool(title) and not PRIVATE_TITLE.search(re.sub(r"[_+.-]+", " ", normalize(title)))


def public_text(text):
    return not (SECRET.search(text) or len(set(EMAIL.findall(text.lower()))) >= 3 or len(set(RUT.findall(text))) >= 2
                or re.search(r"\b(?:nomina de estudiantes|rut del alumno|calificaciones finales)\b", normalize(text)))


def local_files(root):
    for relative, code, term in LOCAL_SOURCES:
        source = root / relative
        paths = [source] if source.is_file() else source.rglob("*")
        for path in paths:
            if not path.is_file() or path.is_symlink() or path.suffix.lower() not in FORMATS:
                continue
            parts = path.relative_to(root).parts
            if any(part.startswith(".") or part.lower() in SKIP_DIRECTORIES for part in parts):
                continue
            if path.resolve().is_relative_to(root.resolve()):
                yield path, code, term


def label_for(title, kind):
    text = normalize(title)
    if re.search(r"\b(prueba|certamen|examen|control)\b", text):
        return "Prueba"
    if re.search(r"\b(guia|apuntes|resumen)\b", text):
        return "Guía de estudio"
    if re.search(r"\b(lab|laboratorio|ejercicios?)\b", text):
        return "Ejercicio"
    return TYPE_LABELS.get(kind, "Archivo")


def compiled(db, private, public, digest, extension, write_atomic, withdraw):
    guardada = db.vista(digest, extension)
    cached = ((guardada["formato"], guardada["nombre"], guardada["resumen"])
              if guardada and guardada["revision"] == PREVIEW_REVISION else None)
    if cached and (cached[1] is None or f"/biblioteca/datos/vistas/{cached[1]}" in withdraw
                   or (public / cached[1]).is_file()):
        return cached
    try:
        kind, suffix, content, text = preview(private / digest, extension)
        if not content or len(content) > 50_000_000 or not public_text(text):
            raise ValueError("Vista previa no publicable")
        filename = hashlib.sha256(content).hexdigest() + suffix
        destination = public / filename
        if not destination.is_file() and f"/biblioteca/datos/vistas/{filename}" not in withdraw:
            write_atomic(destination, content)
        summary = re.sub(r"\s+", " ", text).strip()[:800]
    except (OSError, ValueError, KeyError, IndexError, RuntimeError, ImportError, ParseError,
            zipfile.BadZipFile, subprocess.SubprocessError):
        kind, filename, summary = None, None, ""
    db.guardar_vista(digest, extension, PREVIEW_REVISION, kind, filename, summary)
    return kind, filename, summary


def build_catalog(db, blobs, public, workspace, store, archived_attachment, write_atomic, withdraw=(),
                  assignment_term=None, historical=False):
    output = public / "vistas"
    output.mkdir(parents=True, exist_ok=True)
    grouped = {}

    def add(title, course, source_kind, digest, extension):
        code, subject, term = course
        if not code or not public_title(title):
            return
        kind, filename, summary = compiled(db, blobs, output, digest, extension, write_atomic, withdraw)
        if not filename or f"/biblioteca/datos/vistas/{filename}" in withdraw:
            return
        key = (code, digest)
        entry = grouped.setdefault(key, {
            "titulo": title, "asignatura": subject, "codigo": code, "tipo": label_for(title, source_kind),
            "semestres": [], "alias": [], "descripcion": "", "palabras": summary, "visor": kind,
            "url": f"/biblioteca/datos/vistas/{filename}", "extension": extension.lstrip(".").upper(),
        })
        if term and term not in entry["semestres"]:
            entry["semestres"].append(term)
        if title != entry["titulo"] and title not in entry["alias"]:
            entry["alias"].append(title)

    strict = assignment_term is not None
    # Antes esto era un JOIN sobre la SQLite del archivador. El estado ahora vive
    # en memoria y `recorrer_versiones` reproduce el mismo recorrido: interno con
    # `courses`, externo con `course_codes` y, cuando `strict`, interno también
    # con `provenance`. El orden sigue siendo el de archivado, que es lo que daba
    # el `ORDER BY v.rowid`.
    for fila in db.recorrer_versiones(con_procedencia=strict):
        title, body, attachment = fila["title"], fila["body"], fila["attachment"]
        extension, kind = fila["extension"], fila["kind"]
        course_title, term, course_code = fila["course_title"], fila["term"], fila["course_code"]
        linked = fila["linked"] if strict else False
        course = course_info(course_title, term, course_code)
        if historical and kind not in ("archivo", "tarea", "pagina"):
            continue
        if strict or historical:
            name = re.sub(r"[_+.-]+", " ", normalize(title))
            if STUDENT_TITLE.search(name):
                continue
            if strict and (kind == "tarea" or linked or ASSIGNMENT_TITLE.search(name)) and course[2] != assignment_term:
                continue
        if attachment and extension in FORMATS:
            add(title, course, kind, attachment, extension)
        elif kind in TYPE_LABELS and public_title(title):
            text = (blobs / body).read_text(encoding="utf-8")
            text = re.sub(r"https?://\S+", "", text)
            text = text.replace("[[", "").replace("]]", "")
            if len(text) > len(title) + 18:
                add(title, course, kind, store(blobs, text.encode()), ".txt")

    if not (strict or historical) and workspace and workspace.is_dir():
        for path, code, term in local_files(workspace):
            generic = path.stem.lower() in {"readme", "index"}
            name = path.parent.name if generic else path.stem
            title = name.replace("_", " ").strip()
            if not public_title(title):
                continue
            digest = archived_attachment(path, db, blobs)
            if digest:
                add(title, (code, SUBJECTS[code][0], term), "archivo", digest, path.suffix.lower())

    entries = list(grouped.values())
    for entry in entries:
        entry["semestres"].sort(reverse=True)
    entries.sort(key=lambda entry: (normalize(entry["asignatura"]), normalize(entry["titulo"])))
    files = {entry["url"].rsplit("/", 1)[-1] for entry in entries}
    for path in output.iterdir():
        if path.is_file() and path.name not in files:
            path.unlink()
    return entries
