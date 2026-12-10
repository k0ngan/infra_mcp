"""Avisa por correo cuando entra una solicitud de privacidad.

───────── Por que esto es un servicio aparte ─────────

La solicitud se guarda en `biblioteca.solicitudes`, en Postgres, y hasta ahora
ahi se quedaba: la unica forma de verla era acordarse de correr
`docker compose exec biblioteca-aportes node cuentas.mjs solicitudes`. La
pantalla, en cambio, promete que «la administracion revisa cada solicitud» y
cita la Ley 19.628. Esa promesa dependia de la memoria de una persona.

Lo obvio seria mandar el correo desde `datos`, que es quien recibe la fila. No
se puede, y no por una limitacion tecnica sino por una decision que ya esta
tomada y escrita en docker-compose.yml, en el comentario de `biblioteca-publica`:

    «Se agrega NGINX a la red interna, y no `datos` a una con salida: asi el
     servicio que tiene la base sigue sin internet.»

`datos-red` es `internal: true` y ahi circulan hashes de contrasena. Darle
salida a Internet a ese contenedor para mandar un correo al mes seria gastar esa
defensa completa a cambio de muy poco.

Entonces se invierte: este servicio tiene salida y NO tiene base. No conoce el
DSN de Postgres ni el token de `datos`. Lo unico que sabe hacer es armar un
mensaje de texto con cuatro campos y entregarlo por SMTP.

───────── Lo que NO acepta, que es la parte de seguridad ─────────

**El destinatario no viene en la peticion.** Esta en AVISOS_DESTINO, en la
configuracion del contenedor. Si viniera en el cuerpo, esto seria un relay
abierto: cualquier contenedor de la red —y el formulario es publico, por el
tunel— podria mandar correo a quien quisiera firmado con la cuenta del
proyecto, y la cuenta de Gmail duraria lo que tarda en llegar la primera queja.

Tampoco acepta HTML ni un cuerpo ya armado: el mensaje se construye aca, con
campos tipados y validados, y se manda en text/plain.

El `smtplib` y el `email` son de la libreria estandar, asi que esto no agrega
ninguna dependencia. La forma del remitente esta copiada de
Proyecto_HM/ods/app/email_sender.py, que es el que ya usa esta misma cuenta.
"""
import hmac
import json
import os
import pathlib
import re
import smtplib
import ssl
import sys
from email.message import EmailMessage
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

# 8091 es aportes, 8092 el buscador viejo, 8093 datos. Este es el 8094.
PUERTO = 8094

CORREO = re.compile(r"^[^\s@]+@[^\s@]+\.[^\s@]+$")
FOLIO = re.compile(r"^[0-9a-f]{4,64}$")

# Los mismos cinco de PRIVACY_TYPES en aportes.mjs:13. Si alla se agrega uno y
# aca no, el aviso se rechaza con 400 y el log lo dice: la solicitud igual queda
# guardada, porque quien llama no espera por esto.
TIPOS = {
    "acceso": "acceso a sus datos",
    "correccion": "correccion de sus datos",
    "eliminacion": "eliminacion de sus datos",
    "retiro": "retiro de un material",
    "otro": "otra consulta",
}


def secreto(variable, directo=None):
    """Un secreto desde archivo, no desde variable de entorno.

    Igual que en datos/servidor.py: una variable con el secreto adentro queda a
    la vista en `docker inspect` y en `docker compose config`.
    """
    ruta = os.environ.get(variable)
    if ruta:
        try:
            return pathlib.Path(ruta).read_text(encoding="utf-8").strip()
        except OSError as error:
            print(f"no se pudo leer {variable}: {error}", file=sys.stderr)
            return ""
    return (os.environ.get(directo) or "").strip() if directo else ""


TOKEN = secreto("AVISOS_TOKEN_ARCHIVO", "AVISOS_TOKEN")
CLAVE = secreto("AVISOS_SMTP_CLAVE_ARCHIVO", "AVISOS_SMTP_CLAVE")
USUARIO = (os.environ.get("AVISOS_SMTP_USUARIO") or "").strip()
DESTINO = (os.environ.get("AVISOS_DESTINO") or "").strip()
SERVIDOR = os.environ.get("AVISOS_SMTP_HOST") or "smtp.gmail.com"
# 465 y no 587: TLS desde el saludo, sin STARTTLS. Es lo que usa ODS con esta
# misma cuenta, asi que es el camino ya probado contra este servidor.
PUERTO_SMTP = int(os.environ.get("AVISOS_SMTP_PUERTO") or "465")
FIRMA = os.environ.get("AVISOS_REMITENTE") or "Biblioteca UTEM"


def configurado():
    return bool(USUARIO and CLAVE and DESTINO)


def armar(solicitud):
    """El mensaje, ya validado. Lanza ValueError si algun campo no sirve.

    Separado del envio a proposito: asi se puede probar que el mensaje queda
    bien sin tocar un servidor de correo.
    """
    folio = str(solicitud.get("folio") or "")
    correo = str(solicitud.get("correo") or "")
    tipo = str(solicitud.get("tipo") or "")
    detalle = str(solicitud.get("detalle") or "")

    # El folio va en el Asunto y el correo en Reply-To, asi que los dos se
    # validan contra un patron sin espacios. Un salto de linea ahi seria una
    # cabecera inyectada —otro destinatario, otro Asunto—; EmailMessage lo
    # rechazaria igual, pero vale no llegar hasta ahi.
    if not FOLIO.match(folio):
        raise ValueError("folio invalido")
    if not CORREO.match(correo) or len(correo) > 180:
        raise ValueError("correo invalido")
    if tipo not in TIPOS:
        raise ValueError(f"tipo desconocido: {tipo[:30]}")
    if not 10 <= len(detalle) <= 2000:
        raise ValueError("detalle fuera de rango")

    mensaje = EmailMessage()
    mensaje["From"] = f"{FIRMA} <{USUARIO}>"
    mensaje["To"] = DESTINO
    # Para poder contestarle directo desde el cliente de correo, sin copiar la
    # direccion a mano. No es el From: firmar con la direccion de quien reclama
    # haria que Gmail lo marque como suplantacion.
    mensaje["Reply-To"] = correo
    mensaje["Subject"] = f"Solicitud de privacidad {folio} ({tipo})"
    mensaje.set_content(
        f"Entro una solicitud de {TIPOS[tipo]} en la biblioteca publica.\n"
        f"\n"
        f"Folio:    {folio}\n"
        f"Tipo:     {tipo}\n"
        f"Contacto: {correo}\n"
        f"\n"
        f"Detalle:\n"
        f"{detalle}\n"
        f"\n"
        f"--\n"
        f"La solicitud ya quedo guardada en la base. Para verlas todas:\n"
        f"  docker compose exec biblioteca-aportes node cuentas.mjs solicitudes\n"
        f"\n"
        f"Ley 19.628: hay que responderle a esta persona, no solo archivar el\n"
        f"folio. Si pide eliminacion o retiro, la pantalla le prometio revision.\n",
        subtype="plain",
        charset="utf-8",
    )
    return mensaje


def enviar(mensaje):
    """Lo entrega por SMTP. Lanza smtplib.SMTPException o OSError si falla."""
    with smtplib.SMTP_SSL(
        SERVIDOR, PUERTO_SMTP, timeout=20, context=ssl.create_default_context()
    ) as servidor:
        servidor.login(USUARIO, CLAVE)
        servidor.send_message(mensaje)


class Handler(BaseHTTPRequestHandler):
    def log_message(self, *_):
        pass

    def reply(self, estado, datos):
        cuerpo = json.dumps(datos, ensure_ascii=False).encode()
        self.send_response(estado)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Cache-Control", "no-store")
        self.send_header("Content-Length", str(len(cuerpo)))
        self.end_headers()
        self.wfile.write(cuerpo)

    def autorizado(self):
        pedido = (self.headers.get("Authorization") or "").removeprefix("Bearer ").strip()
        # compare_digest y no ==: la comparacion normal se corta en el primer
        # byte distinto y filtra cuanto acerto quien prueba.
        return bool(TOKEN) and hmac.compare_digest(pedido, TOKEN)

    def do_GET(self):
        # Fuera del token, igual que /salud en datos: es lo que consulta el
        # healthcheck de Docker y no dice nada de nadie.
        if self.path != "/salud":
            return self.reply(404, {"error": "Ruta desconocida"})
        return self.reply(200 if configurado() else 503, {"ok": configurado()})

    def do_POST(self):
        if not self.autorizado():
            return self.reply(401, {"error": "Falta el token o no corresponde"})
        if self.path != "/aviso":
            return self.reply(404, {"error": "Ruta desconocida"})
        if not configurado():
            print("SMTP sin configurar: el aviso se descarta", file=sys.stderr)
            return self.reply(503, {"error": "SMTP sin configurar"})

        largo = int(self.headers.get("Content-Length") or 0)
        if largo <= 0 or largo > 10_000:
            return self.reply(400, {"error": "Cuerpo vacio o demasiado grande"})
        try:
            solicitud = json.loads(self.rfile.read(largo))
            if not isinstance(solicitud, dict):
                raise ValueError("el cuerpo tiene que ser un objeto")
            mensaje = armar(solicitud)
        except (ValueError, TypeError) as error:
            print(f"aviso rechazado: {error}", file=sys.stderr)
            return self.reply(400, {"error": str(error)[:200]})

        try:
            enviar(mensaje)
        except (smtplib.SMTPException, OSError) as error:
            # El texto completo al log y una frase corta a quien llamo: el error
            # de SMTP puede traer la direccion del servidor y el usuario, y eso
            # no tiene por que viajar de vuelta.
            print(f"envio fallido: {type(error).__name__}: {error}", file=sys.stderr)
            return self.reply(502, {"error": "No se pudo entregar el correo"})

        print(f"aviso enviado: folio={solicitud.get('folio')}", file=sys.stderr)
        return self.reply(200, {"enviado": True})


if __name__ == "__main__":
    if not configurado():
        # Arranca igual, para que nada quede esperando un servicio que no
        # levanta. Lo que no hace es arrancar callado: esto se ve en
        # `docker compose logs biblioteca-avisos`.
        print(
            "AVISO: faltan AVISOS_SMTP_USUARIO, la clave o AVISOS_DESTINO. "
            "Las solicitudes de privacidad se van a guardar igual, pero nadie "
            "va a recibir el correo.",
            file=sys.stderr,
        )
    ThreadingHTTPServer(("0.0.0.0", PUERTO), Handler).serve_forever()
