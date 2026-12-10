-- Esto SI es inicializacion: corre una sola vez, cuando el volumen de datos
-- nace vacio. Por eso aqui van solo las extensiones y nada de esquema.
--
-- unaccent para plegar tildes y pg_trgm para subcadenas y erratas: los dos hacen
-- falta cuando el indice de busqueda de la biblioteca deje el FTS5 de SQLite.
-- Se declaran desde ya porque CREATE EXTENSION necesita superusuario y este es
-- el unico momento en que el contenedor lo tiene a mano.
CREATE EXTENSION IF NOT EXISTS unaccent;
CREATE EXTENSION IF NOT EXISTS pg_trgm;
