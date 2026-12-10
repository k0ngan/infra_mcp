-- Las cuentas de colaboradores de la biblioteca, que eran la tercera SQLite.
--
-- Los tipos copian los de biblioteca/cuentas.mjs:17-30 tal cual, y eso es
-- deliberado: `salt` y `hash` van como TEXT porque alla se guardan en
-- hexadecimal, y las fechas van como BIGINT de milisegundos porque alla son
-- Date.now(). Pasarlas a BYTEA y TIMESTAMPTZ se veria mas prolijo y obligaria a
-- convertir en los dos sentidos en cada llamada, cambiando el orden del
-- ORDER BY de authenticate() y la forma de lo que imprime el comando de
-- solicitudes. No vale la pena: la migracion tiene que ser invisible.

CREATE TABLE IF NOT EXISTS biblioteca.cuentas (
  usuario           TEXT PRIMARY KEY,
  correo            TEXT   NOT NULL,
  -- Hexadecimal, igual que en SQLite. El scrypt se queda en Node, que es el
  -- unico dueno de sus parametros (N=32768 aqui, distinto del de la plataforma).
  salt              TEXT   NOT NULL,
  hash              TEXT   NOT NULL,
  alta              BIGINT NOT NULL,
  politica          TEXT   NOT NULL,
  canvas_verificado BIGINT,
  terminos          TEXT
);

-- NO es unico, y esa es la parte que importa. authenticate()
-- (biblioteca/cuentas.mjs:54-57) ordena por canvas_verificado y RECORRE varias
-- filas del mismo correo probando la contrasena en cada una: los duplicados son
-- comportamiento esperado, no un defecto que haya que impedir. Poner aqui el
-- UNIQUE "obvio" romperia el inicio de sesion de quien tenga dos cuentas.
CREATE INDEX IF NOT EXISTS cuentas_correo ON biblioteca.cuentas (lower(correo));

CREATE TABLE IF NOT EXISTS biblioteca.autorizaciones (
  id      BIGSERIAL PRIMARY KEY,
  usuario TEXT   NOT NULL REFERENCES biblioteca.cuentas(usuario) ON DELETE CASCADE,
  fecha   BIGINT NOT NULL,
  version TEXT   NOT NULL,
  ramos   INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS autorizaciones_usuario ON biblioteca.autorizaciones (usuario, fecha);

CREATE TABLE IF NOT EXISTS biblioteca.solicitudes (
  folio   TEXT   PRIMARY KEY,
  correo  TEXT   NOT NULL,
  tipo    TEXT   NOT NULL,
  detalle TEXT   NOT NULL,
  fecha   BIGINT NOT NULL
);
CREATE INDEX IF NOT EXISTS solicitudes_fecha ON biblioteca.solicitudes (fecha);
