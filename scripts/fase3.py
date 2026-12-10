"""Exporta adjuntos de un solo vault, construye el indice y mide su repeticion."""
import argparse
import hashlib
import importlib
import json
import math
from pathlib import Path
import re
import sqlite3
import sys
import time
import tempfile
import unicodedata
from datetime import datetime, timezone

import pyarrow as pa
import pyarrow.parquet as pq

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
    with sqlite3.connect(lote / "indice.sqlite") as db:
        db.execute("DROP TABLE IF EXISTS pasajes")
        db.execute("""CREATE VIRTUAL TABLE pasajes USING fts5(
            texto, cita UNINDEXED, archivo UNINDEXED, lugar UNINDEXED,
            sha256 UNINDEXED, corrida UNINDEXED, tokenize='unicode61 remove_diacritics 2')""")
        campos = ("texto", "cita", "archivo", "lugar", "sha256", "corrida")
        ordenadas = sorted(tuple(f[campo] for campo in campos) for f in convertidas)
        db.executemany("INSERT INTO pasajes VALUES (?, ?, ?, ?, ?, ?)", ordenadas)
        guardadas = db.execute("SELECT texto,cita,archivo,lugar,sha256,corrida FROM pasajes ORDER BY rowid").fetchall()
    assert guardadas == ordenadas
    return lote, hashlib.sha256(json.dumps(guardadas).encode()).hexdigest()


def buscar(db, consulta):
    palabras = re.findall(r"[^\W_]+", consulta)
    if not palabras:
        return []
    return db.execute("""SELECT cita, archivo, lugar, corrida FROM pasajes
        WHERE pasajes MATCH ? ORDER BY rank, rowid LIMIT 10""",
        (" OR ".join(f'"{p}"' for p in palabras),)).fetchall()


def normalizar(texto):
    return "".join(c for c in unicodedata.normalize("NFD", texto.casefold())
                   if not unicodedata.combining(c))


def p95(tiempos):
    return round(sorted(tiempos)[math.ceil(.95 * len(tiempos)) - 1], 3) if tiempos else None


def medir(ramo, consultas, salida):
    inicio = time.perf_counter()
    filas, anteriores, adjuntos, errores = extraer(ramo)
    salida.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(dir=salida) as temporal:
        preparado, huella = construir(ramo, filas, Path(temporal))
        segundos = round(time.perf_counter() - inicio, 3)
        lote = salida / preparado.name
        try:
            preparado.rename(lote)
        except OSError:
            if not (lote / "indice.sqlite").is_file():
                raise
    with tempfile.TemporaryDirectory(dir=salida) as temporal:
        _, repetida = construir(ramo, filas, Path(temporal))
    assert huella == repetida
    nuevas = {f["cita"] for f in filas}
    assert anteriores <= nuevas
    tiempos = []
    base = []
    muestras = []
    textos = [normalizar(f["texto"]) for f in filas]
    con_resultados = 0
    with sqlite3.connect(lote / "indice.sqlite") as db:
        for consulta in consultas:
            palabras = re.findall(r"[^\W_]+", normalizar(consulta))
            for repeticion in range(1, 11):
                inicio = time.perf_counter()
                resultado = buscar(db, consulta)
                tiempos.append((time.perf_counter() - inicio) * 1000)
                inicio = time.perf_counter()
                [texto for texto in textos if any(palabra in texto for palabra in palabras)]
                base.append((time.perf_counter() - inicio) * 1000)
                muestras.append(dict(consulta=consulta, repeticion=repeticion,
                                     fts5_ms=tiempos[-1], barrido_ms=base[-1]))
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
    return dict(adjuntos=len(adjuntos), fuentes_antes=len(anteriores), fuentes_despues=len(nuevas),
                pasajes=len(filas), pasajes_pagina_o_lamina=sum(f["lugar"].startswith(("página ", "lámina ")) for f in filas),
                errores_extraccion=errores, reindexacion_s=segundos, indice_identico=huella == repetida,
                consultas=len(consultas), con_resultados=con_resultados, p95_ms=p95(tiempos),
                p95_lineal_ms=p95(base), muestras=muestras)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("ramo", type=Path)
    parser.add_argument("--salida", type=Path, required=True)
    parser.add_argument("--consulta", action="append", default=[])
    args = parser.parse_args()
    print(json.dumps(medir(args.ramo.resolve(), args.consulta, args.salida.resolve()),
                     ensure_ascii=False, indent=2))
