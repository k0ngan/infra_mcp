-- El indice de busqueda de la biblioteca, que hasta ahora era SQLite con FTS5.
--
-- Esto NO es un reemplazo equivalente y conviene decirlo aqui, no solo en el
-- README. Lo que cambia esta anotado donde corresponde mas abajo.

CREATE SCHEMA IF NOT EXISTS biblioteca;

-- unaccent es STABLE, no IMMUTABLE, asi que CREATE INDEX sobre unaccent(x) falla
-- con "functions in index expression must be marked IMMUTABLE". El motivo es
-- real: el diccionario se puede cambiar en caliente y entonces la funcion no
-- seria estable entre llamadas. La forma de dos argumentos fija el diccionario, y
-- con eso si es honesto declararla inmutable.
--
-- La CONSULTA tiene que pasar por esta misma funcion o no encuentra nada.
CREATE OR REPLACE FUNCTION biblioteca.sin_tildes(TEXT) RETURNS TEXT
  LANGUAGE sql IMMUTABLE STRICT PARALLEL SAFE AS
  $$ SELECT public.unaccent('public.unaccent'::regdictionary, $1) $$;

-- Las generaciones del indice.
--
-- Esto es lo que MEJORA respecto de SQLite, no lo que empata. Antes el indice se
-- reconstruia en un archivo temporal y se reemplazaba de golpe (indice.py:80,
-- :109), con los lectores abriendolo `immutable` e invalidando su cache por el
-- st_ino/st_mtime_ns del archivo (busqueda.py:50-51). Funcionaba, pero no tenia
-- vuelta atras: una vez reemplazado, el anterior ya no existia.
--
-- Aqui se construye una generacion nueva que ningun lector ve, y una transaccion
-- la promueve. Los lectores en vuelo conservan su snapshot por MVCC, que es la
-- propiedad que daba el `immutable`. Y se guarda la generacion anterior, asi que
-- el indice gana rollback.
CREATE TABLE IF NOT EXISTS biblioteca.generaciones (
  generacion  BIGSERIAL PRIMARY KEY,
  -- El mismo sha256 del contenido que ya calculaba indice.py:70: si no cambio,
  -- no se reconstruye nada.
  fingerprint TEXT        NOT NULL,
  -- Lo que antes era metadata('options'): los valores posibles de cada faceta.
  opciones    JSONB       NOT NULL,
  creada      TIMESTAMPTZ NOT NULL DEFAULT now(),
  vigente     BOOLEAN     NOT NULL DEFAULT false
);

-- Indice parcial unico: "hay dos generaciones vigentes" se vuelve imposible por
-- construccion, no algo que haya que recordar comprobar.
CREATE UNIQUE INDEX IF NOT EXISTS generaciones_vigente
  ON biblioteca.generaciones (vigente) WHERE vigente;

CREATE TABLE IF NOT EXISTS biblioteca.indice (
  generacion BIGINT  NOT NULL REFERENCES biblioteca.generaciones(generacion) ON DELETE CASCADE,
  id         INTEGER NOT NULL,
  -- El mismo `brief` que guardaba la tabla resources.
  data       JSONB   NOT NULL,
  -- Lo que iba a fts5(title): titulo, asignatura, tipo, codigo, alias, temas,
  -- semestres. Pesa mas que el cuerpo, igual que el 4.0 del bm25.
  titulo     TEXT    NOT NULL,
  -- Lo que iba a fts5(body): palabras, descripcion y texto extraido.
  cuerpo     TEXT    NOT NULL,

  -- 'simple' y NO 'spanish', y esto es deliberado.
  --
  -- El indice de hoy NO tiene stemming: indice.py:11 es una lista de 18
  -- stopwords que se aplica a la CONSULTA, no al indice, y el tokenizador
  -- unicode61 de FTS5 no deriva nada. Entrar con 'spanish' agregaria stemming y
  -- la lista de stopwords de Postgres de una sola vez, y entonces la comparacion
  -- con el indice viejo dejaria de medir la migracion para medir dos cosas
  -- mezcladas. Primero paridad medible; el stemming espanol, despues y aparte.
  tsv tsvector GENERATED ALWAYS AS (
        setweight(to_tsvector('simple', biblioteca.sin_tildes(coalesce(titulo, ''))), 'A') ||
        setweight(to_tsvector('simple', biblioteca.sin_tildes(coalesce(cuerpo, ''))), 'B')
      ) STORED,
  PRIMARY KEY (generacion, id)
);

CREATE INDEX IF NOT EXISTS indice_tsv  ON biblioteca.indice USING GIN (tsv);
-- El filtro de vista de indice.py:134, que descarta modulos y paginas de curso.
CREATE INDEX IF NOT EXISTS indice_tipo ON biblioteca.indice ((data->>'tipo'));
-- Para subcadenas y erratas, que es la parte que el prefix='2 3 4' de FTS5
-- cubria de paso.
CREATE INDEX IF NOT EXISTS indice_trgm
  ON biblioteca.indice USING GIN (biblioteca.sin_tildes(titulo) gin_trgm_ops);

CREATE TABLE IF NOT EXISTS biblioteca.facetas (
  generacion BIGINT  NOT NULL,
  clave      TEXT    NOT NULL,
  valor      TEXT    NOT NULL,
  recurso    INTEGER NOT NULL,
  PRIMARY KEY (generacion, clave, valor, recurso),
  FOREIGN KEY (generacion, recurso)
    REFERENCES biblioteca.indice(generacion, id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS facetas_recurso ON biblioteca.facetas (generacion, recurso);
