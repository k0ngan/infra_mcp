"""Usuarios, configuracion y sesiones.

Todo aqui conserva una propiedad del archivo que reemplaza: se lee y se escribe
el CONJUNTO COMPLETO, no fila por fila. `usuarios.json` se reescribia entero en
cada cambio y `sesiones.json` tambien, y la validacion de web/src/usuarios.mjs:90
—correos repetidos, vaults compartidos— esta escrita sobre el objeto entero.

Conservar esa forma es lo que permite que toda la logica de usuarios.mjs siga
igual: revisar(), derivarId(), las comprobaciones de choque y los mensajes de
error no se tocan. Lo unico que cambia es de donde salen los datos. Con dos o
cuatro usuarios, reemplazar el conjunto cuesta lo mismo que actualizar una fila
y evita tener dos semanticas distintas que mantener.

El hash de la contrasena pasa de largo: se guarda y se devuelve como un texto
opaco. La derivacion y la verificacion se quedan en Node (web/src/auth.mjs:86),
que es el unico dueno de los parametros de scrypt; tenerlos en dos lenguajes es
la forma de que se desincronicen sin que nadie se entere. La contrasena en claro
no cruza un socket nunca.
"""

USUARIOS = """
SELECT id, nombre, correo, rol, contrasena, vault, subdir
FROM plataforma.usuarios
ORDER BY id
"""


def leer_usuarios(conexion):
    """El mapa de usuarios con la misma forma que la clave "usuarios" del JSON."""
    with conexion.cursor() as cur:
        cur.execute(USUARIOS)
        return {
            id: {
                "nombre": nombre,
                "correo": correo,
                "rol": rol,
                "contrasena": contrasena,
                "vault": vault,
                "subdir": subdir,
            }
            for id, nombre, correo, rol, contrasena, vault, subdir in cur.fetchall()
        }


def escribir_usuarios(conexion, usuarios):
    """Reemplaza el conjunto completo, en una transaccion.

    El DELETE y los INSERT van juntos: o queda el conjunto nuevo entero o queda
    el viejo entero. Nunca un estado intermedio donde falte alguien, que es
    exactamente lo que el archivo garantizaba al reescribirse de una vez.

    Las sesiones de los usuarios que desaparecen se van con ellos por el
    ON DELETE CASCADE, que es cerrarSesionesDe() hecho por el motor.
    """
    with conexion.transaction(), conexion.cursor() as cur:
        ids = list(usuarios.keys())
        if ids:
            cur.execute("DELETE FROM plataforma.usuarios WHERE id <> ALL(%s)", (ids,))
        else:
            cur.execute("DELETE FROM plataforma.usuarios")

        for id, u in usuarios.items():
            cur.execute(
                "INSERT INTO plataforma.usuarios "
                "  (id, nombre, correo, rol, contrasena, vault, subdir) "
                "VALUES (%s, %s, %s, %s, %s, %s, %s) "
                "ON CONFLICT (id) DO UPDATE SET "
                "  nombre = EXCLUDED.nombre, correo = EXCLUDED.correo, "
                "  rol = EXCLUDED.rol, contrasena = EXCLUDED.contrasena, "
                "  vault = EXCLUDED.vault, subdir = EXCLUDED.subdir",
                (
                    id,
                    u.get("nombre") or id,
                    (u.get("correo") or "").strip().lower(),
                    u.get("rol") or "estudiante",
                    u.get("contrasena"),
                    u.get("vault") or "",
                    u.get("subdir") or "Canvas",
                ),
            )
    return len(usuarios)


def leer_sesiones(conexion):
    """Las sesiones vivas, sin tocar nada.

    La clave es el SHA-256 del token, no el token: ver escribir_sesiones().
    """
    with conexion.cursor() as cur:
        # El barrido de las vencidas se fue de aqui: un GET no deberia modificar
        # nada, y si algo reintenta la peticion —un proxy, un healthcheck— lo
        # volvia a ejecutar. Ahora lo hace barrer_vencidas(), que corre en el
        # mismo hilo que ya carga los eventos cada 30 s.
        cur.execute(
            "SELECT token_sha, usuario, (extract(epoch FROM expira) * 1000)::bigint "
            "FROM plataforma.sesiones"
        )
        return {sha: {"usuarioId": usuario, "expira": expira} for sha, usuario, expira in cur.fetchall()}


def escribir_sesiones(conexion, sesiones):
    """Reemplaza el conjunto completo de sesiones.

    Lo que llega como clave es el SHA-256 del token, nunca el token. El token
    son 32 bytes al azar que viven solo en la cookie del navegador; aqui se
    guarda su huella. Asi un dump de esta base no es un juego de cookies vivas
    con las que entrar como otra persona.

    No hace falta un hash lento: no hay nada que adivinar por diccionario en 32
    bytes aleatorios, solo hay que no guardarlos en claro.
    """
    guardadas = 0
    with conexion.transaction(), conexion.cursor() as cur:
        cur.execute("DELETE FROM plataforma.sesiones")
        for sha, sesion in sesiones.items():
            # El SELECT en vez de un VALUES suelto no es adorno: la tabla tiene
            # clave foranea a usuarios, y una sesion de alguien que todavia no
            # esta migrado tumbaria la transaccion entera y borraria TODAS las
            # sesiones. Asi la huerfana se salta y las demas se guardan.
            cur.execute(
                "INSERT INTO plataforma.sesiones (token_sha, usuario, expira) "
                "SELECT %s, id, to_timestamp(%s / 1000.0) "
                "FROM plataforma.usuarios WHERE id = %s "
                "ON CONFLICT (token_sha) DO NOTHING",
                (sha, sesion["expira"], sesion["usuarioId"]),
            )
            guardadas += cur.rowcount
    return guardadas


def barrer_vencidas(conexion):
    """Borra las sesiones que ya vencieron. Devuelve cuantas.

    Aparte de leer, porque leer no deberia escribir. Lo llama el hilo de fondo
    del servicio, que ya pasa cada 30 segundos por otra cosa.
    """
    with conexion.cursor() as cur:
        cur.execute("DELETE FROM plataforma.sesiones WHERE expira <= now()")
        return cur.rowcount
