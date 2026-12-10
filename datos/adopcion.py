"""El cuadro de adopcion, agregado en SQL en vez de en memoria.

Lo que esto reemplaza es resumen() en web/src/metricas.mjs:298, que lee el JSONL
COMPLETO y lo reagrega en cada peticion (:135). Con 24 eventos da igual; el punto
es que el costo crece con el registro y aca no.

Esta escrito para dar exactamente lo mismo que la version en memoria, no algo
parecido. Hay un script de paridad que lo compara campo por campo, y mientras no
coincidan la plataforma sigue sirviendo el calculo en JS.

Dos cosas que hay que replicar con cuidado porque son faciles de errar:

  - Los DIAS SE CUENTAN EN UTC. `dia()` en metricas.mjs:225 hace
    iso.slice(0, 10) sobre una fecha que registrar() escribio con toISOString(),
    que siempre es UTC. El contenedor de Postgres tiene TZ America/Santiago, asi
    que `t::date` daria el dia chileno y los eventos de la tarde caerian en otro
    dia. De ahi el AT TIME ZONE 'UTC' explicito.

    (Que los dias se cuenten en UTC y no en Santiago es discutible: alguien que
    estudia a las 21:30 de un lunes aparece como martes. Pero eso es un defecto
    del original y arreglarlo aqui haria que la comparacion de paridad dejara de
    significar nada. Se replica igual y se reporta aparte.)

  - LOS USUARIOS LOS TRAE QUIEN PREGUNTA. Las metricas no conocen la
    configuracion: quien se registro y nunca hizo nada tiene que aparecer con
    todo en cero. Si se recorrieran solo los eventos, los que se registraron y no
    volvieron —que son justo los que hay que mirar— desapareceran del informe.
    Hay una prueba que lo verifica (test/metricas.test.mjs).
"""

# Los mismos nombres de EVENTOS en web/src/metricas.mjs:43-54. Duplicados aca
# porque este servicio no lee JavaScript; si alla se agrega uno, aca tambien.
SESION = "sesion.abierta"
COOKIE = "cookie.guardada"
SINCRONIZACION = "sincronizacion.lanzada"
GUIA = "guia.creada"
CHAT = "chat.mensaje"

# Un milisegundo ISO con Z, igual que lo que devuelve toISOString() en JS. Sin
# esto Postgres entrega "+00:00" y los textos no calzan en la comparacion.
ISO = 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'

AGREGADO = """
SELECT
  usuario,  -- {tabla} se interpola abajo; ver resumen() por que es seguro
  count(*)                                                AS eventos,
  count(*) FILTER (WHERE evento = %(sesion)s)             AS sesiones,
  count(*) FILTER (WHERE evento = %(sincronizacion)s)     AS sincronizaciones,
  count(*) FILTER (WHERE evento = %(guia)s)               AS guias,
  count(*) FILTER (WHERE evento = %(chat)s)               AS mensajes_chat,
  count(*) FILTER (WHERE evento = %(cookie)s) > 0         AS paso_cookie,
  count(*) FILTER (WHERE evento = %(sincronizacion)s) > 0 AS paso_sincronizacion,
  count(*) FILTER (WHERE evento = %(guia)s) > 0           AS paso_guia,
  count(DISTINCT (t AT TIME ZONE 'UTC')::date)            AS dias_activos,
  to_char(min(t) AT TIME ZONE 'UTC', %(iso)s)             AS primera,
  to_char(max(t) AT TIME ZONE 'UTC', %(iso)s)             AS ultima,
  -- En milisegundos, para que el piso de los dias lo haga Python con la misma
  -- aritmetica que hace JS y no se escapen diferencias de redondeo.
  (extract(epoch FROM max(t)) * 1000)::bigint             AS ultima_ms
FROM {tabla}
WHERE usuario = ANY(%(usuarios)s)
GROUP BY usuario
"""

ENCUESTAS = """
SELECT usuario, respuestas, to_char(primera AT TIME ZONE 'UTC', %(iso)s) AS cuando
FROM {tabla}
WHERE usuario = ANY(%(usuarios)s)
"""

DIA_MS = 24 * 60 * 60 * 1000


def _vacio():
    """Lo que le toca a quien no tiene ni un evento: todo en cero, no ausente."""
    return {
        "eventos": 0, "sesiones": 0, "sincronizaciones": 0, "guias": 0,
        "mensajes_chat": 0, "paso_cookie": False, "paso_sincronizacion": False,
        "paso_guia": False, "dias_activos": 0, "primera": None, "ultima": None,
        "ultima_ms": None,
    }


def _limpio(valor):
    """12.0 se vuelve 12.

    JS no distingue enteros de flotantes, asi que pct() devuelve 12 donde Python
    devuelve 12.0 y json lo escribe "12.0". La comparacion de paridad fallaria
    por un decimal que no significa nada.
    """
    return int(valor) if float(valor) == int(valor) else valor


def _pct(n, total):
    """round(n/total*1000)/10, igual que pct() en metricas.mjs:318."""
    if total == 0:
        return 0
    return _limpio(round(n / total * 1000) / 10)


def _es_numero(valor):
    """Un numero de verdad. En Python True es int, y aqui no deberia contar."""
    return isinstance(valor, (int, float)) and not isinstance(valor, bool)


# Las unicas tablas que resumen() acepta. No es una lista de permitidos por
# cortesia: los nombres se interpolan en el SQL porque un identificador no se
# puede parametrizar, asi que la unica forma de que eso sea seguro es que no
# venga de la peticion. Las "prueba" son TEMPORARY, de la sesion, y existen para
# que el script de paridad pueda comparar sobre datos sinteticos sin tocar la
# medicion de verdad.
TABLAS = {
    "real": ("plataforma.eventos", "plataforma.encuestas"),
    "prueba": ("eventos_prueba", "encuestas_prueba"),
}


def resumen(conexion, usuarios, ahora_ms, origen="real"):
    """El cuadro completo. `usuarios` son dicts con id, nombre, correo y rol."""
    tabla_eventos, tabla_encuestas = TABLAS[origen]
    ids = [u["id"] for u in usuarios]

    agregados, encuestas = {}, {}
    if ids:
        with conexion.cursor() as cur:
            cur.execute(AGREGADO.format(tabla=tabla_eventos), {
                "usuarios": ids, "iso": ISO, "sesion": SESION, "cookie": COOKIE,
                "sincronizacion": SINCRONIZACION, "guia": GUIA, "chat": CHAT,
            })
            columnas = [d.name for d in cur.description]
            for fila in cur.fetchall():
                dato = dict(zip(columnas, fila))
                agregados[dato.pop("usuario")] = dato

            cur.execute(ENCUESTAS.format(tabla=tabla_encuestas), {"usuarios": ids, "iso": ISO})
            for usuario, respuestas, cuando in cur.fetchall():
                encuestas[usuario] = {"respuestas": respuestas, "cuando": cuando}

    filas = []
    for u in usuarios:
        a = agregados.get(u["id"]) or _vacio()
        encuesta = encuestas.get(u["id"])

        dias_desde = None
        if a["ultima_ms"] is not None:
            dias_desde = int((ahora_ms - a["ultima_ms"]) // DIA_MS)

        pasos = {
            "cookie": bool(a["paso_cookie"]),
            "sincronizacion": bool(a["paso_sincronizacion"]),
            "guia": bool(a["paso_guia"]),
        }
        filas.append({
            "id": u["id"], "nombre": u["nombre"], "correo": u["correo"], "rol": u["rol"],
            "termino": pasos["cookie"] and pasos["sincronizacion"] and pasos["guia"],
            "pasos": pasos,
            "uso": {
                "eventos": a["eventos"], "sesiones": a["sesiones"],
                "sincronizaciones": a["sincronizaciones"], "guias": a["guias"],
                "mensajes_chat": a["mensajes_chat"],
            },
            "actividad": {
                "primera": a["primera"], "ultima": a["ultima"],
                "dias_activos": a["dias_activos"],
                "dias_desde_ultima": dias_desde,
                # Dos dias distintos: entrar diez veces en una tarde y no
                # aparecer nunca mas no es retencion, es una prueba.
                "vuelve": a["dias_activos"] >= 2,
                "activo_ultimos_7_dias": dias_desde is not None and dias_desde <= 7,
            },
            "encuesta": {
                "respondida": encuesta is not None,
                "cuando": encuesta["cuando"] if encuesta else None,
                "respuestas": encuesta["respuestas"] if encuesta else None,
            },
        })

    total = len(filas)
    terminaron = sum(1 for f in filas if f["termino"])
    vuelven = sum(1 for f in filas if f["actividad"]["vuelve"])
    activos = sum(1 for f in filas if f["actividad"]["activo_ultimos_7_dias"])
    respondieron = sum(1 for f in filas if f["encuesta"]["respondida"])

    notas = [
        f["encuesta"]["respuestas"]["sirvio"]
        for f in filas
        if f["encuesta"]["respuestas"] and _es_numero(f["encuesta"]["respuestas"].get("sirvio"))
    ]
    promedio = _limpio(round(sum(notas) / len(notas) * 10) / 10) if notas else None

    # El total de eventos es el del registro COMPLETO, no el de estos usuarios:
    # metricas.mjs:347 usa eventos.length, que son todas las lineas del JSONL.
    with conexion.cursor() as cur:
        cur.execute(f"SELECT count(*) FROM {tabla_eventos}")
        (eventos_totales,) = cur.fetchone()

    return {
        "usuarios": total,
        "totales": {
            "terminaron": terminaron,
            "terminaron_pct": _pct(terminaron, total),
            "vuelven": vuelven,
            "vuelven_pct": _pct(vuelven, total),
            "activos_ultimos_7_dias": activos,
            "activos_pct": _pct(activos, total),
            "respondieron_encuesta": respondieron,
            "respondieron_pct": _pct(respondieron, total),
            "guias_generadas": sum(f["uso"]["guias"] for f in filas),
            "eventos_registrados": eventos_totales,
            "promedio_sirvio": promedio,
        },
        "filas": filas,
    }
