"""Exporta adjuntos de un solo vault, construye el indice y mide su repeticion."""
import argparse
import hashlib
import importlib
import json
import math
import os
from pathlib import Path
import re
import sys
import time
import tempfile
import unicodedata
from datetime import datetime, timezone

import pyarrow as pa
import pyarrow.parquet as pq
import psycopg

extractor = importlib.import_module("extraer-texto")


def unidades(archivo):
    if archivo.suffix.lower() == ".pdf":
        import fitz
        with fitz.open(archivo) as pdf:
            for numero, pagina in enumerate(pdf, 1):
                yield f"página {numero}", pagina.get_text()
    else:
        texto = extractor.EXTRACTORES[archivo.suffix.lower()](archivo)
        if archivo.suffix.lower() == ".pptx":
            partes = re.split(r"(?m)^\[Lamina (\d+)\]\n", texto)
            for numero, contenido in zip(partes[1::2], partes[2::2]):
                yield f"lámina {numero}", contenido
        else:
            yield "documento completo", texto


def extraer(ramo):
    filas, anteriores, adjuntos, errores = [], set(), set(), 0
    descargados = sorted(extractor.ruta_larga(ramo / "Descargas").iterdir())
    for archivo in descargados:
        identificador = extractor.id_del_archivo(archivo.name)
        if not identificador or not archivo.is_file():
            continue
        cita = f"archivo:{identificador}"
        adjuntos.add(cita)
        texto_previo = extractor.ruta_larga(ramo / "Fuentes extraidas" / f"{identificador}.txt")
        previo = texto_previo.read_text(encoding="utf-8", errors="replace").strip() if texto_previo.is_file() else ""
        if previo:
            anteriores.add(cita)
        pasajes = []
        try:
            if archivo.suffix.lower() in extractor.EXTRACTORES:
                pasajes = [(lugar, extractor.limpiar(texto)) for lugar, texto in unidades(archivo)]
        except Exception as error:
            errores += 1
            print(f"{cita}: {type(error).__name__}", file=sys.stderr)
        pasajes = [(lugar, texto) for lugar, texto in pasajes if texto]
        if previo and not pasajes:
            pasajes = [("extracto previo sin numeración", previo)]
        if not previo and sum(len(texto) for _, texto in pasajes) < extractor.MINIMO_UTIL:
            continue
        fecha = datetime.fromtimestamp(archivo.stat().st_mtime, timezone.utc).strftime("%Y-%m")
        huella = hashlib.sha256(archivo.read_bytes()).hexdigest()
        for lugar, texto in pasajes:
            filas.append(dict(cita=cita, archivo=archivo.name, lugar=lugar, texto=texto,
                              mes=fecha, sha256=huella))
    return filas, anteriores, adjuntos, errores


def construir(ramo, filas, salida):
    firma = hashlib.sha256(json.dumps(filas, sort_keys=True).encode()).hexdigest()
    salida.mkdir(parents=True, exist_ok=True)
    lote = salida / firma
    lote.mkdir(exist_ok=True)
    curso = int(ramo.name.split("-")[0])
    if filas:
        tabla = pa.Table.from_pylist([dict(f, curso=curso, corrida=firma) for f in filas])
        pq.write_to_dataset(tabla, lote / "parquet", partition_cols=["curso", "mes"],
                            basename_template="parte-{i}.parquet",
                            existing_data_behavior="delete_matching")
        convertidas = pq.read_table(lote / "parquet").to_pylist()
    else:
        convertidas = []
    assert {f["cita"] for f in filas} == {f["cita"] for f in convertidas}
    campos = ("texto", "cita", "archivo", "lugar", "sha256", "corrida")
    ordenadas = sorted(tuple(f[campo] for campo in campos) for f in convertidas)
    return lote, ordenadas


def guardar_indice(db, ambito, curso, corrida, filas):
    clave = (ambito, curso, corrida)
    with db.transaction(), db.cursor() as cur:
        cur.execute("SELECT pg_advisory_xact_lock(hashtextextended(%s, 0))",
                    (json.dumps(clave),))
        cur.execute("""DELETE FROM estudio.pasajes
                       WHERE ambito = %s AND curso = %s AND corrida = %s""", clave)
        cur.executemany("""INSERT INTO estudio.pasajes
            (ambito, curso, corrida, posicion, texto, cita, archivo, lugar, sha256, vector)
            VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, to_tsvector('simple', %s))""",
            [(*clave, posicion, texto, cita, archivo, lugar, sha256, normalizar(texto))
             for posicion, (texto, cita, archivo, lugar, sha256, _) in enumerate(filas)])
        guardadas = cur.execute("""SELECT texto, cita, archivo, lugar, sha256, corrida
            FROM estudio.pasajes WHERE ambito = %s AND curso = %s AND corrida = %s
            ORDER BY posicion""", clave).fetchall()
        if guardadas != filas:
            raise RuntimeError("El índice de PostgreSQL difiere del contenido de Parquet")
    return hashlib.sha256(json.dumps(guardadas).encode()).hexdigest()


def buscar(db, ambito, curso, corrida, palabras):
    if not palabras:
        return []
    return db.execute("""SELECT cita, archivo, lugar, corrida FROM estudio.pasajes
        CROSS JOIN to_tsquery('simple', %s) AS consulta
        WHERE ambito = %s AND curso = %s AND corrida = %s AND vector @@ consulta
        ORDER BY ts_rank_cd(vector, consulta) DESC, posicion LIMIT 10""",
        (" | ".join(palabras), ambito, curso, corrida)).fetchall()


def normalizar(texto):
    return "".join(c for c in unicodedata.normalize("NFD", texto.casefold())
                   if not unicodedata.combining(c))


def p95(tiempos):
    return round(sorted(tiempos)[math.ceil(.95 * len(tiempos)) - 1], 3) if tiempos else None


def medir(db, ambito, ramo, consultas, salida):
    inicio = time.perf_counter()
    filas, anteriores, adjuntos, errores = extraer(ramo)
    nuevas = {f["cita"] for f in filas}
    if not anteriores <= nuevas:
        raise RuntimeError("La extracción perdió identificadores previamente citables")
    curso = int(ramo.name.split("-")[0])
    salida.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(dir=salida) as temporal:
        preparado, ordenadas = construir(ramo, filas, Path(temporal))
        lote = salida / preparado.name
        try:
            preparado.rename(lote)
        except OSError:
            if not (lote.is_dir() and (not filas or (lote / "parquet").is_dir())):
                raise
    huella = guardar_indice(db, ambito, curso, lote.name, ordenadas)
    segundos = round(time.perf_counter() - inicio, 3)
    with tempfile.TemporaryDirectory(dir=salida) as temporal:
        _, repetidas = construir(ramo, filas, Path(temporal))
    repetida = hashlib.sha256(json.dumps(repetidas).encode()).hexdigest()
    if huella != repetida:
        raise RuntimeError("La segunda construcción produjo un contenido distinto")
    tiempos = []
    base = []
    muestras = []
    textos = [normalizar(f["texto"]) for f in filas]
    con_resultados = 0
    for consulta in consultas:
        palabras = re.findall(r"[^\W_]+", normalizar(consulta))
        for repeticion in range(1, 11):
            inicio = time.perf_counter()
            resultado = buscar(db, ambito, curso, lote.name, palabras)
            tiempos.append((time.perf_counter() - inicio) * 1000)
            inicio = time.perf_counter()
            [texto for texto in textos if any(palabra in texto for palabra in palabras)]
            base.append((time.perf_counter() - inicio) * 1000)
            muestras.append(dict(consulta=consulta, repeticion=repeticion,
                                 postgres_ms=tiempos[-1], barrido_ms=base[-1]))
        con_resultados += bool(resultado)
    registro = {}
    for fila in filas:
        fuente = registro.setdefault(fila["cita"], {"archivo": fila["archivo"], "lugares": []})
        fuente["lugares"].append(fila["lugar"])
    destino = extractor.ruta_larga(ramo / ".fase3-procedencia.json")
    with tempfile.NamedTemporaryFile(mode="w", encoding="utf-8", dir=destino.parent,
                                     delete=False) as archivo:
        json.dump(dict(corrida=lote.name, fuentes=registro), archivo, ensure_ascii=False)
    Path(archivo.name).replace(destino)
    return dict(motor="postgresql", adjuntos=len(adjuntos),
                fuentes_antes=len(anteriores), fuentes_despues=len(nuevas),
                pasajes=len(filas), pasajes_pagina_o_lamina=sum(f["lugar"].startswith(("página ", "lámina ")) for f in filas),
                errores_extraccion=errores, reindexacion_s=segundos, indice_identico=huella == repetida,
                consultas=len(consultas), con_resultados=con_resultados, p95_ms=p95(tiempos),
                p95_lineal_ms=p95(base), muestras=muestras)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("ramo", type=Path)
    parser.add_argument("--salida", type=Path, required=True)
    parser.add_argument("--ambito", required=True, help="Identificador del vault autorizado")
    parser.add_argument("--consulta", action="append", default=[])
    args = parser.parse_args()
    if not args.ambito.strip():
        parser.error("--ambito no puede estar vacío")
    dsn = os.environ.get("DATOS_DSN")
    if not dsn:
        parser.error("Configura DATOS_DSN o ejecuta el servicio estudio-indice de Compose")
    archivo_clave = os.environ.get("DATOS_CLAVE_ARCHIVO")
    credenciales = {"password": Path(archivo_clave).read_text(encoding="utf-8").rstrip()} if archivo_clave else {}
    with psycopg.connect(dsn, autocommit=True, **credenciales) as db:
        resumen = medir(db, args.ambito.strip(), args.ramo.resolve(), args.consulta, args.salida.resolve())
    print(json.dumps(resumen, ensure_ascii=False, indent=2))
