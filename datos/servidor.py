"""El servicio de datos: lo unico de esta plataforma que habla SQL.

La forma es la misma de biblioteca/busqueda.py, que ya funciona: un
ThreadingHTTPServer de la libreria estandar, sin framework, con el log de
peticiones apagado y respuestas que declaran Content-Length y no se cachean.

Lo que NO expone, y es la decision de seguridad de todo esto: no hay ningun
endpoint que reciba SQL. Cada ruta es una sentencia fija parametrizada. Un
POST /sql seria mas corto de escribir y convertiria este servicio en una
inyeccion de SQL con autenticacion.

Puerto 8093: el 8091 es biblioteca-aportes y el 8092 biblioteca-busqueda.
"""
import hmac
import json
import os
import pathlib
import sys
import urllib.parse
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

import psycopg
from psycopg_pool import ConnectionPool

import adopcion
import cargar_indice
import cuentas
import eventos
import indice_pg
import migrar
import plataforma

PUERTO = 8093

# El registro de eventos y las encuestas, montados de solo lectura. Quien los
# escribe sigue siendo la plataforma, con node:fs y de forma sincrona; esto solo
# los lee para llevarlos a la base.
EVENTOS = os.environ.get("DATOS_EVENTOS", "/metricas/eventos.jsonl")
ENCUESTAS = os.environ.get("DATOS_ENCUESTAS", "/metricas/encuestas.json")

VERSION_ESQUEMA = 0


def leer_secreto(variable, directo=None):
    """Un secreto desde archivo, no desde variable de entorno.

    Por lo mismo que la clave de Postgres: una variable con el secreto adentro
    queda a la vista en `docker inspect` y en `docker compose config`. Se acepta
    la variable directa igual, para poder correr esto a mano sin montar nada.
    """
    ruta = os.environ.get(variable)
    if ruta:
        return pathlib.Path(ruta).read_text(encoding="utf-8").strip()
    return (os.environ.get(directo) or "").strip() if directo else ""


# El token que exige a quien llame. Dos capas lo protegen y ninguna sobra: la red
# `datos-red` es internal, asi que no hay puerta desde el anfitrion; y este token,
# porque aqui circulan hashes de contrasena y una red interna sigue siendo
# alcanzable por cualquier contenedor que alguien le agregue manana.
TOKEN = leer_secreto("DATOS_TOKEN_ARCHIVO", "DATOS_TOKEN")


def dsn():
    """La cadena de conexion, con la clave leida de archivo y no de variable.

    Una variable de entorno con la contrasena adentro queda a la vista en
    `docker inspect` y en `docker compose config`. El archivo vive en secretos/,
    que ya esta en .gitignore.
    """
    base = os.environ.get("DATOS_DSN") or "host=postgres dbname=plataforma user=plataforma"
    ruta = os.environ.get("DATOS_CLAVE_ARCHIVO")
    if ruta:
        clave = pathlib.Path(ruta).read_text(encoding="utf-8").strip()
        return f"{base} password={clave}"
    return base


def esperar_a_postgres(cadena, intentos=30, espera=2):
    """Postgres puede tardar en aceptar conexiones aunque el contenedor ya este.

    El healthcheck de compose cubre el caso normal; esto cubre el reinicio, donde
    el servicio puede llegar antes. Falla con un mensaje y no con un stack.
    """
    for intento in range(1, intentos + 1):
        try:
            with psycopg.connect(cadena, connect_timeout=5) as conexion:
                return conexion.info.server_version
        except psycopg.OperationalError as error:
            if intento == intentos:
                raise SystemExit(
                    f"Postgres no respondio tras {intentos} intentos: {error}\n"
                    f"Revisa que este arriba:  docker compose ps postgres"
                )
            print(f"esperando a postgres ({intento}/{intentos})", file=sys.stderr)
            time.sleep(espera)
    return None


class Handler(BaseHTTPRequestHandler):
    def log_message(self, *_):
        pass

    def reply(self, status, datos):
        cuerpo = json.dumps(datos, ensure_ascii=False, separators=(",", ":")).encode()
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Cache-Control", "no-store")
        self.send_header("Content-Length", str(len(cuerpo)))
        self.end_headers()
        self.wfile.write(cuerpo)

    def autorizado(self):
        """compare_digest y no ==, para no filtrar el token por tiempos."""
        if not TOKEN:
            return False
        cabecera = self.headers.get("Authorization", "")
        if not cabecera.startswith("Bearer "):
            return False
        return hmac.compare_digest(cabecera[7:], TOKEN)

    def busqueda(self, consulta):
        """La busqueda de la biblioteca, con el mismo contrato de hoy.

        Fuera del token a proposito, igual que /salud: esto lo consume la pagina
        publica a traves de nginx, que es lo mismo que hacia con
        biblioteca-busqueda en el 8092. Lo que sirve es el catalogo YA FILTRADO,
        o sea lo que cualquiera puede ver abriendo la biblioteca.

        La validacion es la misma que biblioteca/busqueda.py:40-48: tope de
        caracteres, rango del offset y vistas de una lista cerrada. Un parametro
        raro responde 400 y no llega al SQL.
        """
        try:
            params = urllib.parse.parse_qs(consulta, max_num_fields=12)
            query = params.get("q", [""])[0][:180]
            offset = int(params.get("desde", ["0"])[0])
            vista = params.get("vista", [""])[0]
            if not 0 <= offset <= 1_000_000 or vista not in {"", "ramos", "archivos"}:
                raise ValueError("Rango invalido")
            filtros = {
                clave: params[clave][0][:180]
                for clave in indice_pg.FACETS
                if clave in params
            }
        except ValueError:
            return self.reply(400, {"error": "Consulta invalida"})

        topes = {"ramos": 9, "archivos": 10}
        try:
            with POOL.connection() as conexion:
                return self.reply(200, indice_pg.buscar(
                    conexion, query, filtros, offset, topes.get(vista, 36), vista
                ))
        except LookupError:
            return self.reply(503, {"error": "Indice en preparacion"})
        except Exception as error:
            print(f"busqueda fallida: {error}", file=sys.stderr)
            return self.reply(503, {"error": "Indice en preparacion"})

    def do_GET(self):
        # /salud queda fuera del token a proposito: es lo que consulta el
        # healthcheck de Docker, no dice nada de nadie, y meterle el token
        # obligaria a poner el secreto dentro del healthcheck.
        ruta = urllib.parse.urlsplit(self.path)

        # La busqueda de la biblioteca va antes del token: la consume la pagina
        # publica por nginx, igual que antes consumia el 8092.
        if ruta.path == "/biblioteca/busqueda":
            return self.busqueda(ruta.query)

        if self.path == "/salud":
            try:
                with POOL.connection() as conexion, conexion.cursor() as cur:
                    cur.execute("SELECT 1")
                    cur.fetchone()
                return self.reply(200, {"ok": True, "migracion": VERSION_ESQUEMA})
            except Exception as error:
                return self.reply(503, {"ok": False, "error": str(error)[:200]})

        if not self.autorizado():
            return self.reply(401, {"error": "Falta el token o no corresponde"})

        if ruta.path == "/biblioteca/cuentas":
            correo = urllib.parse.parse_qs(ruta.query).get("correo", [""])[0][:200]
            if not correo:
                return self.reply(400, {"error": "Falta el correo"})
            try:
                with POOL.connection() as conexion:
                    return self.reply(200, {"cuentas": cuentas.por_correo(conexion, correo)})
            except Exception as error:
                return self.reply(503, {"error": str(error)[:300]})

        if ruta.path == "/biblioteca/solicitudes":
            try:
                with POOL.connection() as conexion:
                    return self.reply(200, {"solicitudes": cuentas.solicitudes(conexion)})
            except Exception as error:
                return self.reply(503, {"error": str(error)[:300]})

        if self.path in ("/plataforma/usuarios", "/plataforma/sesiones"):
            clave = self.path.rsplit("/", 1)[1]
            leer = plataforma.leer_usuarios if clave == "usuarios" else plataforma.leer_sesiones
            try:
                with POOL.connection() as conexion:
                    return self.reply(200, {clave: leer(conexion)})
            except Exception as error:
                return self.reply(503, {"error": str(error)[:300]})

        return self.reply(404, {"error": "Ruta desconocida"})

    def do_PUT(self):
        """Reemplaza un conjunto completo.

        PUT y no PATCH a proposito: lo que llega es el conjunto entero, igual que
        cuando usuarios.json se reescribia de una vez. Esa semantica es la que
        permite que la validacion de usuarios.mjs —correos repetidos, vaults
        compartidos— siga operando sobre el objeto completo sin cambiar una sola
        linea, y que un cambio quede entero o no quede.
        """
        if not self.autorizado():
            return self.reply(401, {"error": "Falta el token o no corresponde"})

        destinos = {
            "/plataforma/usuarios": ("usuarios", plataforma.escribir_usuarios),
            "/plataforma/sesiones": ("sesiones", plataforma.escribir_sesiones),
        }
        if self.path not in destinos:
            return self.reply(404, {"error": "Ruta desconocida"})

        clave, escribir = destinos[self.path]
        try:
            pedido = self.cuerpo()
            conjunto = pedido.get(clave)
            if not isinstance(conjunto, dict):
                raise ValueError(f'Falta "{clave}" y tiene que ser un objeto')
        except (ValueError, TypeError) as error:
            return self.reply(400, {"error": str(error)[:200]})

        try:
            with POOL.connection() as conexion:
                return self.reply(200, {"guardados": escribir(conexion, conjunto)})
        except Exception as error:
            return self.reply(503, {"error": str(error)[:300]})

    def cuerpo(self):
        """El JSON del cuerpo, con tope de tamano.

        El tope no es paranoia: el resumen recibe la lista de usuarios, y sin
        limite una peticion podria pedirle al servicio que se coma la memoria
        que tiene acotada en 256 MiB.
        """
        largo = int(self.headers.get("Content-Length") or 0)
        if largo <= 0 or largo > 1_000_000:
            raise ValueError("Cuerpo vacio o demasiado grande")
        return json.loads(self.rfile.read(largo))

    @staticmethod
    def resumen_de_prueba(conexion, usuarios, ahora, lista, encuestas):
        """Agrega sobre tablas TEMPORARY, para el script de paridad.

        TEMPORARY y no una tabla normal que luego se limpia: son de la sesion de
        Postgres y desaparecen solas al cerrarla, asi que no hay forma de que
        datos de prueba queden olvidados al lado de la medicion real. Tampoco se
        ven desde otra conexion.

        Se envuelve en una transaccion que SIEMPRE se revierte: aunque alguien
        cambie esto manana y use tablas normales, no deja rastro.
        """
        with conexion.transaction(force_rollback=True), conexion.cursor() as cur:
            cur.execute(
                "CREATE TEMPORARY TABLE eventos_prueba ("
                "  t TIMESTAMPTZ NOT NULL, usuario TEXT NOT NULL,"
                "  evento TEXT NOT NULL, datos JSONB"
                ") ON COMMIT DROP"
            )
            cur.execute(
                "CREATE TEMPORARY TABLE encuestas_prueba ("
                "  usuario TEXT PRIMARY KEY, respuestas JSONB NOT NULL,"
                "  primera TIMESTAMPTZ NOT NULL, actualizada TIMESTAMPTZ NOT NULL"
                ") ON COMMIT DROP"
            )
            if lista:
                cur.executemany(
                    "INSERT INTO eventos_prueba (t, usuario, evento, datos) "
                    "VALUES (%s, %s, %s, %s)",
                    [
                        (e["t"], str(e["u"]), str(e["e"]),
                         json.dumps(e["d"]) if e.get("d") else None)
                        for e in lista
                        if e.get("t") and e.get("u") and e.get("e")
                    ],
                )
            if encuestas:
                cur.executemany(
                    "INSERT INTO encuestas_prueba "
                    "(usuario, respuestas, primera, actualizada) VALUES (%s, %s, %s, %s)",
                    [
                        (usuario, json.dumps(v.get("respuestas") or {}),
                         v["respondida"], v.get("actualizada") or v["respondida"])
                        for usuario, v in encuestas.items()
                        if isinstance(v, dict) and v.get("respondida")
                    ],
                )
            return adopcion.resumen(conexion, usuarios, ahora, origen="prueba")

    def do_POST(self):
        if not self.autorizado():
            return self.reply(401, {"error": "Falta el token o no corresponde"})

        # Las operaciones de cuentas. Cada una es una sentencia fija; ninguna
        # recibe ni devuelve contrasenas en claro, solo el salt y el hash que
        # deriva y compara Node.
        OPERACIONES = {
            "/biblioteca/cuentas",
            "/biblioteca/cuentas/terminos",
            "/biblioteca/cuentas/verificacion",
            "/biblioteca/cuentas/aporte",
            "/biblioteca/solicitudes",
        }
        if self.path in OPERACIONES:
            try:
                pedido = self.cuerpo()
            except (ValueError, TypeError) as error:
                return self.reply(400, {"error": str(error)[:200]})
            try:
                with POOL.connection() as conexion, conexion.transaction():
                    if self.path == "/biblioteca/cuentas":
                        creada = cuentas.registrar(conexion, pedido)
                        return self.reply(200, {"creada": creada})
                    if self.path == "/biblioteca/cuentas/terminos":
                        n = cuentas.aceptar_terminos(conexion, pedido["usuario"], pedido["version"])
                        return self.reply(200, {"actualizadas": n})
                    if self.path == "/biblioteca/cuentas/verificacion":
                        n = cuentas.anotar_verificacion(conexion, pedido["usuario"], pedido["cuando"])
                        return self.reply(200, {"actualizadas": n})
                    if self.path == "/biblioteca/cuentas/aporte":
                        n = cuentas.anotar_aporte(conexion, pedido["usuario"], pedido["cuando"],
                                                  pedido["version"], pedido["ramos"])
                        return self.reply(200, {"anotadas": n})
                    n = cuentas.solicitud_de_privacidad(
                        conexion, pedido["folio"], pedido["correo"], pedido["tipo"],
                        pedido["detalle"], pedido["cuando"])
                    return self.reply(200, {"anotadas": n})
            except KeyError as falta:
                return self.reply(400, {"error": f"Falta {falta}"})
            except Exception as error:
                return self.reply(503, {"error": str(error)[:300]})

        if self.path == "/plataforma/resumen":
            # Los usuarios los manda quien pregunta y no salen de la base, por
            # ahora a proposito: mientras usuarios.json siga siendo la fuente de
            # verdad de quienes son, pedirlos aca obligaria a migrarlos primero.
            # Asi esta fase no depende de la siguiente.
            try:
                pedido = self.cuerpo()
                usuarios = pedido.get("usuarios") or []
                ahora = int(pedido.get("ahora") or 0)
                if not isinstance(usuarios, list) or not ahora:
                    raise ValueError("Falta usuarios o ahora")
                for u in usuarios:
                    if not isinstance(u, dict) or not u.get("id"):
                        raise ValueError("Un usuario sin id")
            except (ValueError, TypeError) as error:
                return self.reply(400, {"error": str(error)[:200]})

            # Camino de paridad: si la peticion TRAE los eventos, se agregan
            # sobre tablas TEMPORARY de esta sesion en vez de sobre la medicion
            # real. Existe para que scripts/paridad-metricas.mjs pueda comparar
            # con datos sinteticos —varios usuarios, varios dias, el cruce de
            # medianoche UTC— sin escribir una sola fila en la medicion de
            # verdad, que son datos personales de companeros de curso.
            #
            # No recibe rutas de archivo, solo datos: no hay forma de usar esto
            # para que el servicio lea algo del disco.
            sinteticos = pedido.get("eventos")

            try:
                with POOL.connection() as conexion:
                    if sinteticos is None:
                        # Se carga lo que falte antes de responder: si no, el
                        # cuadro podria no incluir el evento que acaba de
                        # ocurrir y parecer que la medicion se perdio.
                        eventos.cargar(conexion, EVENTOS)
                        eventos.cargar_encuestas(conexion, ENCUESTAS)
                        datos = adopcion.resumen(conexion, usuarios, ahora)
                    else:
                        datos = self.resumen_de_prueba(
                            conexion, usuarios, ahora, sinteticos, pedido.get("encuestas") or {}
                        )
                    return self.reply(200, datos)
            except Exception as error:
                return self.reply(503, {"error": str(error)[:300]})

        return self.reply(404, {"error": "Ruta desconocida"})


if __name__ == "__main__":
    cadena = dsn()
    version = esperar_a_postgres(cadena)
    print(f"postgres {version} responde", file=sys.stderr)

    if not TOKEN:
        raise SystemExit(
            "Falta DATOS_TOKEN. Lo genera `npm run preparar` en "
            "secretos/datos-token; sin el, este servicio no atiende nada."
        )

    # Las migraciones corren ANTES de escuchar: si el esquema esta mal, es mejor
    # saberlo aca que en la primera peticion. Es el mismo criterio que usa
    # web/src/servidor.mjs:675 con usuarios.json.
    with psycopg.connect(cadena) as conexion:
        VERSION_ESQUEMA = migrar.aplicar(conexion)

    # ThreadingHTTPServer abre un hilo por peticion, asi que el pool es lo que
    # evita abrir y cerrar una conexion de Postgres por cada una.
    POOL = ConnectionPool(cadena, min_size=2, max_size=8, open=True)

    # El cargador corre solo cada rato, aparte de la carga que hace el resumen
    # antes de responder. Asi la base no queda atras si nadie mira el cuadro.
    eventos.en_segundo_plano(POOL, EVENTOS, ENCUESTAS, plataforma.barrer_vencidas)
    cargar_indice.en_segundo_plano(POOL)

    print(f"datos en http://0.0.0.0:{PUERTO} (esquema v{VERSION_ESQUEMA})", file=sys.stderr)
    ThreadingHTTPServer(("0.0.0.0", PUERTO), Handler).serve_forever()
