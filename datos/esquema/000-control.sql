-- El control de versiones del esquema. Es la unica migracion que se aplica
-- siempre, y por eso todo lo de aqui es IF NOT EXISTS.
--
-- Este repo no tiene framework de migraciones y no se le va a agregar uno. El
-- unico precedente era el ALTER TABLE condicional de biblioteca/cuentas.mjs:31-33,
-- que funcionaba pero no dejaba rastro de lo aplicado. Esto si.
--
-- Lo que NO se usa, a proposito: /docker-entrypoint-initdb.d para el esquema.
-- Esa carpeta solo corre cuando el volumen esta VACIO, asi que funcionaria la
-- primera vez y nunca mas, y el segundo cambio de esquema pasaria en silencio.
-- Ahi va solo lo que de verdad es de inicializacion (las extensiones).
CREATE SCHEMA IF NOT EXISTS migracion;

CREATE TABLE IF NOT EXISTS migracion.aplicadas (
  version  INTEGER     PRIMARY KEY,
  nombre   TEXT        NOT NULL,
  -- Para detectar que alguien EDITO una migracion ya aplicada. Los archivos son
  -- append-only: si este hash no cuadra, el servicio se niega a arrancar y dice
  -- cual es. Es la parte verificable de "append-only".
  sha256   TEXT        NOT NULL,
  aplicada TIMESTAMPTZ NOT NULL DEFAULT now()
);
