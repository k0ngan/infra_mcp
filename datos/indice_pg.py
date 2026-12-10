"""El indice de busqueda de la biblioteca, sobre Postgres.

Traduce lo que hacia biblioteca/indice.py con SQLite y FTS5. Las constantes y
los ayudantes se IMPORTAN de ahi en vez de copiarse: `biblioteca/` se monta de
solo lectura en este contenedor, y toda su cadena de imports es biblioteca
estandar —el unico paquete de fuera, xlrd, se importa dentro de una funcion de
visores.py que aqui nunca se llama—. Asi FACETS, STOP y COURSE_DESCRIPTIONS
tienen un solo dueno.

───────── Lo que NO es equivalente ─────────

Esto no reemplaza FTS5 con algo igual, y conviene tenerlo escrito al lado del
codigo y no solo en el README.

1. EL RANKING CAMBIA. `bm25(terms, 4.0, 1.0)` es un ranking probabilistico con
   IDF y normalizacion por largo de documento. `ts_rank_cd` es densidad de
   cobertura: NO tiene IDF. O sea que una palabra rara y una comun pesan igual,
   cuando en BM25 la rara pesaba mas. El orden de resultados va a diferir, y para
   consultas de una sola palabra sobre titulos cortos puede diferir bastante.

   Lo que si se conserva es el peso relativo: el array {D,C,B,A} con A=1.0 y B=0.4
   reproduce la proporcion del 4.0 contra 1.0 del bm25. Recuperar BM25 de verdad
   pediria una extension (rum, pg_search) y es otra decision.

2. LOS PREFIJOS CORTOS. indice.py:130 le pega `*` a todos los tokens no
   numericos, asi que HOY TODA BUSQUEDA ES POR PREFIJO, servida por la tabla de
   prefijos que FTS5 construye con prefix='2 3 4'. Aqui el equivalente es
   `to_tsquery('token:*')`, que el GIN resuelve recorriendo los lexemas que
   calzan: correcto, pero sin tabla precalculada. Sobre ~2.500 filas no se nota;
   el numero esta medido y va en el informe en vez de afirmar equivalencia.

3. LOS DIACRITICOS. `remove_diacritics 2` descompone en NFKD y descarta los
   combinantes segun Unicode; `unaccent` es una tabla fija de reemplazos. Para el
   espanol coinciden —incluida la ñ, que los dos pliegan a n, asi que "nino"
   seguira encontrando "niño" igual que hoy—; para entrada exotica no tienen por
   que.
"""
import json
import re
import sys

sys.path.insert(0, "/biblioteca")

from catalogo import normalize  # noqa: E402
from indice import COURSE_DESCRIPTIONS, FACETS, STOP, values, words  # noqa: E402

# FACETS se reexporta porque servidor.py valida los filtros contra ella y no
# tiene por que saber que viene de biblioteca/.
__all__ = ["FACETS", "buscar", "construir", "generacion_vigente"]

# El array de pesos de ts_rank_cd va en orden {D, C, B, A}. A es el titulo y B el
# cuerpo; la proporcion 1.0 / 0.4 es la del bm25(terms, 4.0, 1.0).
PESOS = "{0.1, 0.2, 0.4, 1.0}"

# Las dos que la vista de ramos y archivos descarta (indice.py:134).
SIN_VISTA = ("Módulo", "Página de curso")


def generacion_vigente(conexion):
    """La generacion que sirven los lectores, o None si todavia no hay ninguna."""
    with conexion.cursor() as cur:
        cur.execute(
            "SELECT generacion, fingerprint, opciones FROM biblioteca.generaciones WHERE vigente"
        )
        fila = cur.fetchone()
    if not fila:
        return None
    return {"generacion": fila[0], "fingerprint": fila[1], "opciones": fila[2]}


def construir(conexion, entradas, fingerprint):
    """Arma una generacion nueva y la promueve en una transaccion.

    Devuelve el numero de generacion, o el de la vigente si el fingerprint no
    cambio: igual que indice.py:70-76, si el contenido es el mismo no se
    reconstruye nada.
    """
    vigente = generacion_vigente(conexion)
    if vigente and vigente["fingerprint"] == fingerprint:
        return vigente["generacion"], False

    opciones = {
        clave: sorted({v for entrada in entradas for v in values(entrada, clave)})
        for clave in FACETS
    }

    with conexion.transaction(), conexion.cursor() as cur:
        cur.execute(
            "INSERT INTO biblioteca.generaciones (fingerprint, opciones) "
            "VALUES (%s, %s) RETURNING generacion",
            (fingerprint, json.dumps(opciones, ensure_ascii=False)),
        )
        (generacion,) = cur.fetchone()

        filas, facetas = [], []
        for ident, entrada in enumerate(entradas, 1):
            # El mismo `brief` de indice.py:95: todo menos lo que solo sirve para
            # buscar.
            brief = {k: v for k, v in entrada.items() if k not in {"palabras", "alias"}}

            metadata = " ".join([
                entrada["titulo"], entrada["asignatura"], entrada["tipo"],
                entrada.get("codigo", "") or "", entrada.get("extension", "") or "",
                *(entrada.get("alias") or []), *(entrada.get("temas") or []),
                *values(entrada, "semestre"),
            ])
            # Parte los camelCase: "BaseDeDatos" tambien tiene que encontrarse
            # buscando "base". Igual que indice.py:103-105.
            separado = re.sub(r"([a-záéíóú])([A-ZÁÉÍÓÚ0-9])", r"\1 \2", metadata)
            if separado != metadata:
                metadata += " " + separado

            cuerpo = " ".join(
                entrada.get(clave, "") or "" for clave in ("palabras", "descripcion", "texto")
            )

            # ───────── Lo que hace exacta la tokenizacion ─────────
            #
            # Se indexa el flujo de tokens que produce words(), no el texto
            # crudo. words() es `re.findall(r"[a-z0-9]+", normalize(x))`: parte en
            # todo lo que no sea alfanumerico y pliega los diacriticos, que es
            # exactamente lo que hace el tokenizador unicode61 de FTS5 con
            # remove_diacritics 2.
            #
            # Sin esto, el parser de texto de Postgres difiere: "2025-2" para
            # FTS5 son dos tokens, 2025 y 2, mientras que Postgres lo reconoce
            # como un compuesto con reglas propias. Eso se midio: la consulta
            # "2025" daba 187 resultados contra 175, y "1" daba 428 contra 348.
            #
            # Como words() es TAMBIEN la funcion que tokeniza la consulta
            # (buscar(), mas abajo), los dos lados usan la misma regla por
            # construccion y no por coincidencia. El `simple` de to_tsvector ya no
            # tiene nada que partir: recibe palabras en minuscula separadas por
            # espacios.
            #
            # Estas dos columnas son solo para buscar, igual que la tabla `terms`
            # de FTS5. Lo que se muestra sale de `data`, que va intacto.
            metadata = " ".join(words(metadata))
            cuerpo = " ".join(words(cuerpo))

            filas.append((generacion, ident, json.dumps(brief, ensure_ascii=False), metadata, cuerpo))
            facetas.extend(
                (generacion, clave, valor, ident)
                for clave in FACETS
                for valor in values(entrada, clave)
            )

        if filas:
            cur.executemany(
                "INSERT INTO biblioteca.indice (generacion, id, data, titulo, cuerpo) "
                "VALUES (%s, %s, %s, %s, %s)",
                filas,
            )
        if facetas:
            cur.executemany(
                "INSERT INTO biblioteca.facetas (generacion, clave, valor, recurso) "
                "VALUES (%s, %s, %s, %s) ON CONFLICT DO NOTHING",
                facetas,
            )

        # La promocion. Hasta aqui ningun lector vio una sola fila de esta
        # generacion, porque todos filtran por `vigente`.
        cur.execute("UPDATE biblioteca.generaciones SET vigente = false WHERE vigente")
        cur.execute(
            "UPDATE biblioteca.generaciones SET vigente = true WHERE generacion = %s",
            (generacion,),
        )

    # Se conserva la anterior y se sueltan las mas viejas. Dos generaciones es lo
    # que hace falta para poder volver atras; mas es ocupar disco por nada.
    with conexion.transaction(), conexion.cursor() as cur:
        cur.execute(
            "DELETE FROM biblioteca.generaciones WHERE generacion < %s - 1", (generacion,)
        )

    return generacion, True


def _consulta(tokens):
    """La consulta de texto, con prefijo en todo lo que no sea un numero.

    Es lo mismo que hace indice.py:130: un numero se busca exacto —si alguien
    escribe "2026" no quiere "20261"— y lo demas por prefijo.
    """
    partes = [f"{token}:*" if not token.isdecimal() else token for token in tokens]
    return " & ".join(partes)


def buscar(conexion, query="", filtros=None, offset=0, limit=36, vista=""):
    """La misma forma de respuesta que biblioteca/busqueda.py sirve hoy.

    Identica a proposito: asi web/public/biblioteca/biblioteca.js no se toca y la
    paridad se puede comprobar con un diff de dos JSON.
    """
    vigente = generacion_vigente(conexion)
    if not vigente:
        raise LookupError("Indice en preparacion")
    generacion = vigente["generacion"]

    tokens = [p for p in words(query[:180]) if p not in STOP][:14]
    if not tokens:
        tokens = words(query[:180])[:1]

    args = {"generacion": generacion, "limit": limit, "offset": offset}
    condiciones = ["i.generacion = %(generacion)s"]
    orden = "i.id"

    if tokens:
        args["consulta"] = _consulta(tokens)
        condiciones.append("i.tsv @@ to_tsquery('simple', %(consulta)s)")
        orden = (
            f"ts_rank_cd('{PESOS}'::float4[], i.tsv, "
            "to_tsquery('simple', %(consulta)s), 32) DESC, i.id"
        )

    if vista in {"ramos", "archivos"}:
        args["sin_vista"] = list(SIN_VISTA)
        condiciones.append("i.data->>'tipo' <> ALL(%(sin_vista)s)")

    for n, (clave, valor) in enumerate((filtros or {}).items()):
        if clave in FACETS and valor:
            args[f"fc{n}"], args[f"fv{n}"] = clave, valor
            condiciones.append(
                "EXISTS (SELECT 1 FROM biblioteca.facetas f WHERE f.generacion = i.generacion "
                f"AND f.recurso = i.id AND f.clave = %(fc{n})s AND f.valor = %(fv{n})s)"
            )

    # La tabla y el WHERE se arman SEPARADOS, igual que `tables` y `where` en
    # indice.py:144-146, y por la misma razon: la vista de ramos mete JOINs entre
    # medio. Pegarlos antes daba "FROM ... WHERE ... JOIN ...", que es sintaxis
    # invalida y respondia 503 en todas las consultas de esa vista.
    tabla = "FROM biblioteca.indice i"
    where = " WHERE " + " AND ".join(condiciones)
    fuente = tabla + where

    opciones = dict(vigente["opciones"])
    if vista in {"ramos", "archivos"}:
        opciones["tipo"] = [t for t in opciones.get("tipo", []) if t not in SIN_VISTA]

    with conexion.cursor() as cur:
        if vista == "ramos":
            cur.execute(f"""
                SELECT f_ramo.valor,
                       count(DISTINCT i.id),
                       max(i.data->>'codigo'),
                       string_agg(DISTINCT f_sem.valor, ','),
                       max(f_sem.valor)
                {tabla}
                JOIN biblioteca.facetas f_ramo
                  ON f_ramo.generacion = i.generacion AND f_ramo.recurso = i.id
                 AND f_ramo.clave = 'ramo'
                LEFT JOIN biblioteca.facetas f_sem
                  ON f_sem.generacion = i.generacion AND f_sem.recurso = i.id
                 AND f_sem.clave = 'semestre'
                {where}
                GROUP BY f_ramo.valor
            """, args)
            ramos = cur.fetchall()
            # El mismo doble orden de indice.py:154-155: por nombre y despues por
            # semestre mas nuevo, que es el que manda.
            ramos.sort(key=lambda item: normalize(item[0]))
            ramos.sort(key=lambda item: item[4] or "", reverse=True)
            return {
                "total": len(ramos),
                "opciones": opciones,
                "ramos": [
                    {
                        "nombre": nombre,
                        "cantidad": cantidad,
                        "codigo": codigo if codigo and re.fullmatch(r"[A-Z]{4}\d{3,5}", codigo) else "",
                        "descripcion": COURSE_DESCRIPTIONS.get(codigo, ""),
                        "semestres": sorted(sem.split(","), reverse=True) if sem else [],
                    }
                    for nombre, cantidad, codigo, sem, _ in ramos[offset:offset + limit]
                ],
            }

        if vista == "archivos" and not tokens:
            # Sin consulta, la vista de archivos ordena por utilidad, no por id.
            orden = """CASE i.data->>'tipo'
                WHEN 'Guía de estudio' THEN 0 WHEN 'Prueba' THEN 1 WHEN 'Ejercicio' THEN 2
                WHEN 'Actividad' THEN 3 ELSE 4 END, i.id"""

        cur.execute(f"SELECT count(*) {fuente}", args)
        (total,) = cur.fetchone()

        cur.execute(
            f"SELECT i.data {fuente} ORDER BY {orden} LIMIT %(limit)s OFFSET %(offset)s", args
        )
        recursos = [fila[0] for fila in cur.fetchall()]

        # Las facetas de lo que calzo, las seis mas frecuentes de cada clave. Las
        # window functions son identicas a las de SQLite (indice.py:171-175).
        cur.execute(f"""
            WITH calzaron AS (SELECT i.id, i.generacion {fuente}),
            cuentas AS (
              SELECT f.clave, f.valor, count(*) AS cantidad
              FROM biblioteca.facetas f
              JOIN calzaron c ON c.id = f.recurso AND c.generacion = f.generacion
              GROUP BY f.clave, f.valor
            ),
            ordenadas AS (
              SELECT *, row_number() OVER (PARTITION BY clave ORDER BY cantidad DESC, valor) AS pos
              FROM cuentas
            )
            SELECT clave, valor, cantidad FROM ordenadas WHERE pos <= 6 ORDER BY clave, pos
        """, args)
        relaciones = [
            {"filtro": clave, "valor": valor, "cantidad": cantidad}
            for clave, valor, cantidad in cur.fetchall()
        ]

    return {"total": total, "recursos": recursos, "relaciones": relaciones, "opciones": opciones}
