"""Lleva el catalogo publico al indice de Postgres.

───────── Por que es un cargador aparte y no parte del archivador ─────────

El archivador (biblioteca-archivo) corre con `network_mode: none`, y eso es
deliberado: toca el archivo privado, con material que el filtro de privacidad
todavia no separo. Hacerlo hablar con Postgres le quitaria ese aislamiento.

No hace falta. `publish()` (biblioteca/archivo.py:255) ya deja `catalogo.json`
en el volumen compartido, y ese archivo es la salida YA FILTRADA: lo mismo que
sirve la pagina publica. Asi que esto lo lee de ahi y nunca ve `/privado`.

El contenedor que toca lo privado sigue sin red. El que tiene red solo ve lo que
ya era publico.
"""
import hashlib
import json
import pathlib
import sys
import threading
import time

import indice_pg

CATALOGO = "/publico/catalogo.json"

# El catalogo se regenera cuando el archivador cierra un ciclo, que es cada 60 s.
# Mirarlo cada 60 tampoco pierde nada: el fingerprint evita reconstruir si no
# cambio.
INTERVALO = 60


def huella(entradas):
    """El mismo sha256 que calculaba indice.py:70, con el mismo prefijo de version.

    Igual que alla a proposito: asi una base construida desde `catalogo.json` y
    un `busqueda.sqlite` construido por el archivador declaran la misma huella
    para el mismo contenido, y se puede comparar que van a la par.
    """
    data = json.dumps(entradas, ensure_ascii=False, separators=(",", ":"))
    return hashlib.sha256(("3:" + data).encode()).hexdigest()


def cargar(conexion, ruta=CATALOGO):
    """Construye una generacion si el catalogo cambio. Devuelve (generacion, nueva)."""
    archivo = pathlib.Path(ruta)
    if not archivo.exists():
        return None, False
    try:
        entradas = json.loads(archivo.read_text(encoding="utf-8"))
    except ValueError as error:
        print(f"catalogo ilegible: {error}", file=sys.stderr)
        return None, False
    if not isinstance(entradas, list) or not entradas:
        return None, False

    return indice_pg.construir(conexion, entradas, huella(entradas))


def en_segundo_plano(pool, ruta=CATALOGO):
    """Un hilo que revisa el catalogo cada rato y no se muere por un fallo."""

    def bucle():
        while True:
            try:
                with pool.connection() as conexion:
                    generacion, nueva = cargar(conexion, ruta)
                if nueva:
                    print(f"indice reconstruido: generacion {generacion}", file=sys.stderr)
            except Exception as error:
                # Una pasada perdida no justifica tumbar el servicio: el indice
                # vigente sigue sirviendo y la proxima lo recupera.
                print(f"carga del indice fallida: {error}", file=sys.stderr)
            time.sleep(INTERVALO)

    hilo = threading.Thread(target=bucle, name="carga-indice", daemon=True)
    hilo.start()
    return hilo
