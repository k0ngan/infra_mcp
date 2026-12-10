"""Aplica las migraciones pendientes antes de que el servicio empiece a atender.

Sin framework, a proposito: este repo no tiene ninguno y el precedente era un
ALTER TABLE condicional (biblioteca/cuentas.mjs:31-33). Son cuarenta lineas y
hacen tres cosas que ese precedente no hacia:

  - Dejan rastro de lo aplicado, en migracion.aplicadas.
  - Se niegan a arrancar si alguien EDITO una migracion ya aplicada. Los archivos
    son append-only; esto es lo que hace esa regla verificable en vez de un
    acuerdo de palabra.
  - Toman un lock de sesion, asi que dos arranques simultaneos no se pisan.

Y una que sale gratis por estar en Postgres: el DDL es transaccional. Una
migracion a medias no existe. Con SQLite eso no era cierto.
"""
import hashlib
import pathlib
import sys

# Un numero cualquiera pero fijo: lo unico que importa es que todas las replicas
# pidan el MISMO lock. Si dos contenedores arrancan juntos, el segundo espera.
LOCK = 80930001

ESQUEMA = pathlib.Path(__file__).parent / "esquema"


def pendientes(conexion):
    """Las migraciones que faltan, en orden, y cuantas habia ya aplicadas."""
    archivos = sorted(ESQUEMA.glob("[0-9][0-9][0-9]-*.sql"))
    if not archivos:
        raise SystemExit(f"No hay migraciones en {ESQUEMA}")

    with conexion.cursor() as cur:
        # La 000 crea la tabla de control, asi que la primera vez todavia no
        # existe y hay que poder preguntar sin reventar.
        cur.execute("SELECT to_regclass('migracion.aplicadas') IS NOT NULL")
        (hay_control,) = cur.fetchone()
        aplicadas = {}
        if hay_control:
            cur.execute("SELECT version, nombre, sha256 FROM migracion.aplicadas")
            aplicadas = {v: (n, h) for v, n, h in cur.fetchall()}

    falta = []
    for archivo in archivos:
        version = int(archivo.name[:3])
        cuerpo = archivo.read_text(encoding="utf-8")
        digest = hashlib.sha256(cuerpo.encode("utf-8")).hexdigest()

        if version in aplicadas:
            _, previo = aplicadas[version]
            if previo != digest:
                raise SystemExit(
                    f"La migracion {archivo.name} ya esta aplicada pero su contenido "
                    f"cambio.\nLas migraciones son append-only: si hace falta "
                    f"corregir algo, va en una nueva.\n  esperaba sha256 {previo}\n"
                    f"  tiene     sha256 {digest}"
                )
            continue
        falta.append((version, archivo.name, cuerpo, digest))

    return falta, len(aplicadas)


def aplicar(conexion):
    """Corre lo pendiente. Devuelve la version mas alta aplicada."""
    with conexion.cursor() as cur:
        cur.execute("SELECT pg_advisory_lock(%s)", (LOCK,))
    try:
        falta, ya = pendientes(conexion)
        for version, nombre, cuerpo, digest in falta:
            with conexion.transaction(), conexion.cursor() as cur:
                cur.execute(cuerpo)
                cur.execute(
                    "INSERT INTO migracion.aplicadas (version, nombre, sha256) "
                    "VALUES (%s, %s, %s)",
                    (version, nombre, digest),
                )
            print(f"migracion {nombre} aplicada", file=sys.stderr)
        if not falta:
            print(f"esquema al dia ({ya} migraciones)", file=sys.stderr)
    finally:
        with conexion.cursor() as cur:
            cur.execute("SELECT pg_advisory_unlock(%s)", (LOCK,))

    with conexion.cursor() as cur:
        cur.execute("SELECT coalesce(max(version), 0) FROM migracion.aplicadas")
        (version,) = cur.fetchone()
    return version
