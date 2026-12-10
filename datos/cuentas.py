"""Las cuentas de colaboradores de la biblioteca.

Esto NO autentica a nadie: devuelve y guarda FILAS. El scrypt se queda en
biblioteca/cuentas.mjs, que es el unico dueno de sus parametros —N=32768 aqui,
distinto del N=16384 de la plataforma— y la contrasena en claro no cruza un
socket nunca. Tener la derivacion en dos lenguajes es la forma de que los
parametros se desincronicen sin que nadie se entere.

Las operaciones son las mismas de cuentas.mjs, una por una, con la misma
semantica. Lo unico que cambia es donde se guardan.
"""


def registrar(conexion, cuenta):
    """Crea una cuenta solo si ese correo no existe. Devuelve si se creo.

    El INSERT ... SELECT ... WHERE NOT EXISTS se traduce literal desde
    cuentas.mjs:46-50, y conviene no "mejorarlo" con un ON CONFLICT: la condicion
    no es sobre la clave primaria (el usuario, que es aleatorio) sino sobre el
    correo, que a proposito no tiene indice unico.
    """
    with conexion.cursor() as cur:
        cur.execute(
            "INSERT INTO biblioteca.cuentas "
            "  (usuario, correo, salt, hash, alta, politica, terminos) "
            "SELECT %(usuario)s, %(correo)s, %(salt)s, %(hash)s, %(alta)s, "
            "       %(politica)s, %(terminos)s "
            "WHERE NOT EXISTS ("
            "  SELECT 1 FROM biblioteca.cuentas WHERE lower(correo) = lower(%(correo)s)"
            ")",
            cuenta,
        )
        return cur.rowcount == 1


def por_correo(conexion, correo):
    """Las cuentas de un correo, en el orden en que hay que probarlas.

    Devuelve VARIAS a proposito: authenticate() las recorre probando la
    contrasena en cada una. El orden es el mismo de cuentas.mjs:56 —primero la
    verificada en Canvas, despues la mas antigua— porque es el que decide con
    cual se entra cuando hay dos.
    """
    with conexion.cursor() as cur:
        cur.execute(
            "SELECT usuario, correo, salt, hash, terminos FROM biblioteca.cuentas "
            "WHERE lower(correo) = lower(%s) "
            "ORDER BY canvas_verificado DESC NULLS LAST, alta, usuario",
            (correo,),
        )
        return [
            {"usuario": u, "correo": c, "salt": s, "hash": h, "terminos": t}
            for u, c, s, h, t in cur.fetchall()
        ]


def aceptar_terminos(conexion, usuario, version):
    with conexion.cursor() as cur:
        cur.execute(
            "UPDATE biblioteca.cuentas SET terminos = %s WHERE usuario = %s", (version, usuario)
        )
        return cur.rowcount


def anotar_verificacion(conexion, usuario, cuando):
    with conexion.cursor() as cur:
        cur.execute(
            "UPDATE biblioteca.cuentas SET canvas_verificado = %s WHERE usuario = %s",
            (cuando, usuario),
        )
        return cur.rowcount


def anotar_aporte(conexion, usuario, cuando, version, ramos):
    with conexion.cursor() as cur:
        cur.execute(
            "INSERT INTO biblioteca.autorizaciones (usuario, fecha, version, ramos) "
            "VALUES (%s, %s, %s, %s)",
            (usuario, cuando, version, ramos),
        )
        return cur.rowcount


def solicitud_de_privacidad(conexion, folio, correo, tipo, detalle, cuando):
    with conexion.cursor() as cur:
        cur.execute(
            "INSERT INTO biblioteca.solicitudes (folio, correo, tipo, detalle, fecha) "
            "VALUES (%s, %s, %s, %s, %s)",
            (folio, correo, tipo, detalle, cuando),
        )
        return cur.rowcount


def solicitudes(conexion):
    """Lo que imprime `cuentas.mjs solicitudes`, en el mismo orden."""
    with conexion.cursor() as cur:
        cur.execute(
            "SELECT folio, correo, tipo, detalle, fecha FROM biblioteca.solicitudes ORDER BY fecha"
        )
        return [
            {"folio": f, "correo": c, "tipo": t, "detalle": d, "fecha": fe}
            for f, c, t, d, fe in cur.fetchall()
        ]
