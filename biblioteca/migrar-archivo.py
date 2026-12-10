"""Repone el estado del archivador desde `archivo.sqlite`, una vez.

    docker compose stop biblioteca-archivo
    docker compose run --rm biblioteca-archivo python -B /biblioteca/migrar-archivo.py --dry-run
    docker compose run --rm biblioteca-archivo python -B /biblioteca/migrar-archivo.py
    docker compose up -d biblioteca-archivo

`estado.py` saco la contabilidad del archivador de la SQLite y la dejo en un
JSON, pero `Estado.cargar()` no sabe leer la SQLite: sin ese JSON arranca de
cero. Su docstring dice que no se pierde nada porque el ETL vuelve a recorrer
los vaults, y eso vale cuando el material esta en los vaults; con
`--solo-docentes` el unico que se recorre es el buzon de aportes, asi que el
catalogo publico quedo con lo que hubiera ahi ese dia —4 ramos, 134
documentos— en lugar de los 27 ramos y 758 documentos que estaban publicados.

Esto repone esa contabilidad desde el respaldo. No hay que volver a bajar nada
de Canvas: los blobs viven en `/privado/objetos` por su SHA-256 y siguen ahi.
Lo que si cuesta es la primera vuelta del archivador, que vuelve a componer las
vistas previas que la poda del catalogo borro del volumen publico.

Corre DENTRO del contenedor del archivador, que es el unico que monta
`/privado`, y con el archivador PARADO: su bucle guarda el estado al cerrar
cada vuelta, asi que en paralelo pisaria lo que esto escriba.

No borra la SQLite ni la vacia. Queda como respaldo, igual que la de cuentas.

Es idempotente: los cursos entran solo si faltan y `guardar_version` es un
setdefault, asi que correrlo dos veces deja lo mismo que correrlo una. Y lo que
el ETL vivo ya hubiera escrito manda sobre el respaldo, que es mas viejo.
"""

import argparse
import sqlite3
from pathlib import Path

from estado import Estado


def leer(db, consulta):
    return list(db.execute(consulta))


def migrar(db, estado, blobs):
    """Pasa las seis tablas al estado y devuelve lo que no se pudo traer."""
    for fila in leer(db, "SELECT id, title, term FROM courses"):
        estado.guardar_curso(fila["id"], fila["title"], fila["term"], solo_si_falta=True)
    for fila in leer(db, "SELECT id, code FROM course_codes"):
        if fila["id"] not in estado.codigos:
            estado.guardar_codigo(fila["id"], fila["code"])
    for fila in leer(db, "SELECT path, stamp, digest FROM files"):
        if fila["path"] not in estado.archivos:
            estado.guardar_archivo(fila["path"], fila["stamp"], fila["digest"])

    # El catalogo recorre las versiones en el orden en que se archivaron, que es
    # lo que daba el `ORDER BY v.rowid`. Para que el historico conserve el suyo
    # entra primero y lo que ya hubiera en el JSON se reencola detras.
    previas = dict(estado.versiones)
    estado.versiones = {}
    sin_cuerpo, sin_adjunto = 0, 0
    for fila in leer(db, "SELECT item, version, course, title, body, attachment,"
                         " extension, kind FROM versions ORDER BY rowid"):
        if not fila["body"] or not (blobs / fila["body"]).is_file():
            # Una version sin su cuerpo en disco no se puede publicar ni volver a
            # componer: se cuenta y se deja fuera en vez de arrastrar la referencia.
            sin_cuerpo += 1
            continue
        if fila["attachment"] and not (blobs / fila["attachment"]).is_file():
            sin_adjunto += 1
        estado.guardar_version(fila["item"], fila["version"], {
            "course": fila["course"],
            "title": fila["title"],
            "body": fila["body"],
            "attachment": fila["attachment"],
            "extension": fila["extension"],
            "kind": fila["kind"],
        })
    for clave, campos in previas.items():
        estado.versiones.setdefault(clave, campos)

    for fila in leer(db, "SELECT item, version, origin, linked_assignment FROM provenance"):
        if (fila["item"], fila["version"]) in estado.versiones:
            estado.guardar_procedencia(fila["item"], fila["version"],
                                       fila["origin"], bool(fila["linked_assignment"]))
    for fila in leer(db, "SELECT digest, extension, revision, format, filename,"
                         " summary FROM previews"):
        if (fila["digest"], fila["extension"]) not in estado.vistas:
            estado.guardar_vista(fila["digest"], fila["extension"], fila["revision"],
                                 fila["format"], fila["filename"], fila["summary"])
    return sin_cuerpo, sin_adjunto


def main():
    parser = argparse.ArgumentParser(description="Repone el estado del archivador desde la SQLite de respaldo.")
    parser.add_argument("--sqlite", type=Path, default=Path("/privado/archivo.sqlite"))
    parser.add_argument("--estado", type=Path, default=Path("/privado/archivo-estado.json"))
    parser.add_argument("--objetos", type=Path, default=Path("/privado/objetos"))
    parser.add_argument("--dry-run", action="store_true")
    args = parser.parse_args()
    if not args.sqlite.is_file():
        parser.error(f"No existe el respaldo {args.sqlite}")
    if not args.objetos.is_dir():
        parser.error(f"No existe el directorio de blobs {args.objetos}")

    estado = Estado(args.estado).cargar()
    antes = estado.conteos()
    db = sqlite3.connect(f"file:{args.sqlite}?mode=ro", uri=True)
    db.row_factory = sqlite3.Row
    try:
        tablas = {nombre: db.execute(f"SELECT count(*) FROM {nombre}").fetchone()[0]
                  for nombre in ("courses", "course_codes", "files", "versions",
                                 "provenance", "previews")}
        sin_cuerpo, sin_adjunto = migrar(db, estado, args.objetos)
    finally:
        db.close()
    despues = estado.conteos()

    print(f"En {args.sqlite.name}: " + " · ".join(f"{k} {v}" for k, v in tablas.items()))
    print("Estado antes:  cursos %d, recursos %d, versiones %d." % antes)
    print("Estado ahora:  cursos %d, recursos %d, versiones %d." % despues)
    if sin_cuerpo:
        print(f"Versiones dejadas fuera porque su cuerpo ya no esta en {args.objetos}: {sin_cuerpo}")
    if sin_adjunto:
        print(f"Versiones cuyo adjunto ya no esta en {args.objetos}: {sin_adjunto}."
              " Entran, pero el catalogo no podra componerles vista previa.")
    if args.dry_run:
        print("--dry-run: no se escribio nada.")
        return
    print("Estado escrito." if estado.guardar() else "El estado ya estaba al dia: no se escribio.")
    print(f"{args.sqlite.name} se conserva: es el respaldo.")


if __name__ == "__main__":
    main()
