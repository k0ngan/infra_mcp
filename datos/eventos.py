"""Carga el registro de eventos hacia Postgres, sin tocar quien lo escribe.

El punto de todo esto es lo que NO cambia. `registrar()` en
web/src/metricas.mjs:114 es sincrona y nunca lanza, y eso es deliberado: el
comentario que lo defiende dice que perder una medicion no justifica tumbar la
peticion de alguien que esta tratando de estudiar. Pasarla a Postgres por HTTP
la volveria asincrona, le daria una forma nueva de fallar y obligaria a
reescribir sus call sites y sus pruebas.

Asi que el JSONL se queda como esta y pasa a ser el registro de escritura
adelantada: append-only, una linea por evento, lo primero que toca el disco.
Esto lo lee desde su marca de agua y lo lleva a la base, que queda como capa de
consulta. Postgres puede estar caido y la medicion sigue registrandose.

De paso es la arquitectura que pide el ramo —log inmutable mas capa de
servicio—, que es justo lo de Marz y Warren de la bibliografia basica. No se
eligio por eso, pero conviene saber que coincide.

La marca de agua es por BYTE, no por contenido. Dos eventos identicos en el
mismo milisegundo son posibles (el mismo usuario, el mismo tipo, sin datos), asi
que deduplicar por valor perderia uno de los dos y la medicion quedaria corta
sin que nadie lo note.
"""
import json
import pathlib
import sys
import threading
import time

# Cada cuanto mira el archivo. No hace falta mas: el cuadro de adopcion lo
# consulta un administrador de vez en cuando, no es un panel en vivo.
INTERVALO = 30


def _parsear(linea):
    """Una linea del JSONL, o None si no sirve.

    Se salta las lineas a medias igual que leerEventos() en metricas.mjs:132: un
    corte a mitad de escritura no invalida las anteriores.
    """
    try:
        e = json.loads(linea)
    except ValueError:
        return None
    if not isinstance(e, dict) or not (e.get("t") and e.get("u") and e.get("e")):
        return None
    return (e["t"], str(e["u"]), str(e["e"]), json.dumps(e["d"]) if e.get("d") else None)


def cargar(conexion, ruta):
    """Lleva a la base lo que falte del archivo. Devuelve cuantas lineas nuevas.

    Todo en una transaccion: o avanza la marca de agua con las filas adentro, o
    no avanza nada. Si esto se cortara entre el INSERT y el UPDATE, la proxima
    pasada volveria a insertar las mismas filas.
    """
    archivo = pathlib.Path(ruta)
    if not archivo.exists():
        return 0

    nombre = str(ruta)
    with conexion.transaction(), conexion.cursor() as cur:
        # La fila se SIEMBRA antes de bloquearla, y esto no es ceremonia.
        # `FOR UPDATE` bloquea filas, y la primera vez esa fila no existe: no
        # bloquea nada. Como cargar() tiene dos llamadores —el hilo de fondo y
        # el resumen, que carga antes de responder—, en el primer arranque los
        # dos pueden leer `desde = 0`, insertar las mismas lineas y dejar el
        # doble. No hay clave unica que lo impida: se quito a proposito, porque
        # dos eventos identicos en el mismo milisegundo son posibles.
        cur.execute(
            "INSERT INTO plataforma.carga_eventos (archivo) VALUES (%s) "
            "ON CONFLICT (archivo) DO NOTHING",
            (nombre,),
        )
        cur.execute(
            "SELECT bytes FROM plataforma.carga_eventos WHERE archivo = %s FOR UPDATE",
            (nombre,),
        )
        desde = cur.fetchone()[0]

        tamano = archivo.stat().st_size
        if tamano < desde:
            # El archivo se encogio: alguien lo roto, lo truncó o lo reemplazo.
            # Volver a empezar duplicaria todo, asi que se avisa y no se toca.
            print(
                f"AVISO: {nombre} mide {tamano} bytes y la marca de agua va en "
                f"{desde}. No se carga nada: revisalo a mano.",
                file=sys.stderr,
            )
            return 0
        if tamano == desde:
            return 0

        with archivo.open("rb") as abierto:
            abierto.seek(desde)
            crudo = abierto.read()

        # Si la ultima linea no termina en \n, esta a medio escribir: se deja
        # para la proxima pasada y la marca de agua no la incluye.
        completo = crudo.rsplit(b"\n", 1)
        if len(completo) == 2:
            cuerpo, resto = completo[0], completo[1]
        else:
            return 0
        avance = desde + len(cuerpo) + 1

        filas = []
        for linea in cuerpo.decode("utf-8", errors="replace").split("\n"):
            if not linea.strip():
                continue
            evento = _parsear(linea)
            if evento:
                filas.append(evento)

        if filas:
            cur.executemany(
                "INSERT INTO plataforma.eventos (t, usuario, evento, datos) "
                "VALUES (%s, %s, %s, %s)",
                filas,
            )

        cur.execute(
            "INSERT INTO plataforma.carga_eventos (archivo, bytes, lineas, ultima) "
            "VALUES (%s, %s, %s, now()) "
            "ON CONFLICT (archivo) DO UPDATE SET "
            "  bytes = EXCLUDED.bytes, "
            "  lineas = plataforma.carga_eventos.lineas + EXCLUDED.lineas, "
            "  ultima = now()",
            (nombre, avance, len(filas)),
        )
        _ = resto
        return len(filas)


def cargar_encuestas(conexion, ruta):
    """Las encuestas son un JSON que se reescribe entero, asi que se vuelca entero.

    Es una fila por persona y hay una respuesta en total: no vale la pena
    inventarle una marca de agua.
    """
    archivo = pathlib.Path(ruta)
    if not archivo.exists():
        return 0
    try:
        datos = json.loads(archivo.read_text(encoding="utf-8"))
    except ValueError:
        return 0
    if not isinstance(datos, dict):
        return 0

    filas = [
        (usuario, json.dumps(v.get("respuestas") or {}), v.get("respondida"), v.get("actualizada"))
        for usuario, v in datos.items()
        if isinstance(v, dict) and v.get("respondida")
    ]
    if not filas:
        return 0

    with conexion.transaction(), conexion.cursor() as cur:
        cur.executemany(
            "INSERT INTO plataforma.encuestas (usuario, respuestas, primera, actualizada) "
            "VALUES (%s, %s, %s, %s) "
            "ON CONFLICT (usuario) DO UPDATE SET "
            "  respuestas = EXCLUDED.respuestas, "
            # `primera` se conserva: guardarEncuesta (metricas.mjs:205) ya cuida
            # que responder de nuevo no borre cuando fue la primera vez.
            "  actualizada = EXCLUDED.actualizada",
            filas,
        )
    return len(filas)


def en_segundo_plano(pool, eventos, encuestas, barrer=None):
    """Un hilo que carga cada INTERVALO segundos y no se muere por un fallo.

    Daemon a proposito: si el servicio se baja, esto no lo retiene.
    """

    def bucle():
        while True:
            try:
                with pool.connection() as conexion:
                    nuevos = cargar(conexion, eventos)
                    cargar_encuestas(conexion, encuestas)
                    # Las sesiones vencidas se barren aqui y no al leerlas: un
                    # GET no deberia escribir. Es el mismo paseo, sin una
                    # consulta mas por peticion.
                    if barrer:
                        barrer(conexion)
                if nuevos:
                    print(f"cargados {nuevos} eventos nuevos", file=sys.stderr)
            except Exception as error:
                # Igual que registrar(): perder una pasada de carga no justifica
                # tumbar el servicio. La proxima lo recupera, porque la marca de
                # agua no avanzo.
                print(f"carga de eventos fallida: {error}", file=sys.stderr)
            time.sleep(INTERVALO)

    hilo = threading.Thread(target=bucle, name="carga-eventos", daemon=True)
    hilo.start()
    return hilo
