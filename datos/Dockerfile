# El servicio de datos: lo unico en esta plataforma que habla SQL.
#
# Existe para que Node no tenga que hacerlo. package.json declara UNA sola
# dependencia de npm y el README defiende esa promesa como media nota del ramo;
# meter un cliente de Postgres en Node la rompe. Asi que el cliente vive aca, en
# Python, y Node le habla por HTTP con el `fetch` que ya trae.
#
# Es el mismo reparto que ya existe en biblioteca/busqueda.py.
#
# `slim` y NO `alpine`, a diferencia de biblioteca/Dockerfile, y esto se
# comprobo en vez de suponerse: psycopg publica su rueda binaria SOLO para
# manylinux2014_x86_64. Para musl no hay ninguna, asi que sobre alpine pip cae a
# compilar desde fuente y arrastra gcc y libpq-dev. Con slim la rueda entra
# directa y el --require-hashes del precedente se conserva, que es la parte que
# vale la pena copiar.
FROM python:3.13-slim

# Fijadas por version Y por hash. Los hashes salieron de `pip download` real, no
# de un registro a mano: son las cuatro ruedas que resuelve psycopg[binary,pool].
RUN printf '%s\n' \
 'psycopg==3.3.9 --hash=sha256:d2d7d04a1ce6dab4f5b27316bea3b52585cafa2f2d631e5b09dd69823f5c26f6' \
 'psycopg-binary==3.3.9 --hash=sha256:180e4a99904d7a77f826fbb6dd16834bb3313675d8a6f055e39742fda00c33dc' \
 'psycopg-pool==3.3.3 --hash=sha256:9b9cd6a4fcec47a410f7e82d408540e7f77b478509e91b44c1a5457a13e5ff37' \
 'typing-extensions==4.16.0 --hash=sha256:481caa481374e813c1b176ada14e97f1f67a4539ce9cfeb3f350d78d6370c2e8' \
  | pip install --no-cache-dir --only-binary=:all: --require-hashes -r /dev/stdin

WORKDIR /datos
