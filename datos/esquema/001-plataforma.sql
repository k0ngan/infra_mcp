-- Lo que hoy son archivos planos leidos con node:fs.
CREATE SCHEMA IF NOT EXISTS plataforma;

-- Configuracion: lo que en usuarios.json vive FUERA de la clave "usuarios"
-- (canvas_base_url, la ruta del mcp_canvas). Se separa de las personas a
-- proposito: el arranque de servidor.mjs necesita saber donde esta el MCP, y
-- hacerlo depender de la base para eso seria cambiar un fallo legible por un
-- bucle de reinicio.
CREATE TABLE IF NOT EXISTS plataforma.config (
  clave TEXT PRIMARY KEY,
  valor TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS plataforma.usuarios (
  -- El mismo ID_VALIDO de web/src/usuarios.mjs:34, ahora como constraint.
  id         TEXT PRIMARY KEY CHECK (id ~ '^[a-z0-9][a-z0-9_-]{0,31}$'),
  nombre     TEXT NOT NULL,
  correo     TEXT NOT NULL,
  rol        TEXT NOT NULL DEFAULT 'estudiante' CHECK (rol IN ('admin', 'estudiante')),
  -- El registro scrypt tal como lo arma web/src/auth.mjs:105, entero y opaco.
  -- La derivacion y la verificacion se quedan en Node: es el unico dueno de esos
  -- parametros, y tenerlos en dos lenguajes es la forma de que se desincronicen.
  -- La contrasena en claro no cruza un socket nunca.
  contrasena TEXT,
  vault      TEXT NOT NULL,
  subdir     TEXT NOT NULL DEFAULT 'Canvas',
  alta       TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Estos dos indices SON revisar() (web/src/usuarios.mjs:90-128). Los dos
-- invariantes que hoy valida un recorrido a mano sobre el archivo completo pasan
-- a ser declarativos y por fila. Sin citext: usuarios.mjs:106 ya normaliza a
-- minusculas, asi que lower() basta.
CREATE UNIQUE INDEX IF NOT EXISTS usuarios_correo ON plataforma.usuarios (lower(correo));
CREATE UNIQUE INDEX IF NOT EXISTS usuarios_vault  ON plataforma.usuarios (lower(vault));

CREATE TABLE IF NOT EXISTS plataforma.sesiones (
  -- El sha256 del token, no el token. web/src/auth.mjs:70-82 lo guarda en claro
  -- con mode 0600, y para un archivo esta bien; un dump de la base no deberia ser
  -- un set de cookies vivas. El token son 32 bytes al azar (auth.mjs:139), asi
  -- que no hace falta un hash lento: no hay nada que adivinar por diccionario.
  token_sha TEXT PRIMARY KEY,
  usuario   TEXT NOT NULL REFERENCES plataforma.usuarios(id) ON DELETE CASCADE,
  expira    TIMESTAMPTZ NOT NULL,
  abierta   TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS sesiones_expira ON plataforma.sesiones (expira);
-- Ese ON DELETE CASCADE ES cerrarSesionesDe() (web/src/auth.mjs:164), que hoy
-- hay que acordarse de llamar a mano en usuarios.mjs:422.

CREATE TABLE IF NOT EXISTS plataforma.eventos (
  id      BIGSERIAL PRIMARY KEY,
  t       TIMESTAMPTZ NOT NULL,
  -- SIN clave foranea a usuarios, y por dos razones que apuntan al mismo lado.
  --
  -- La primera es de orden: los eventos se cargan antes de que los usuarios
  -- esten migrados, asi que una FK bloquearia la carga de todo evento de un
  -- usuario que todavia no existe en la tabla.
  --
  -- La segunda es de comportamiento, y es la que importa: hoy eliminarUsuario
  -- (usuarios.mjs:406-425) borra al usuario y el JSONL CONSERVA sus eventos. Un
  -- ON DELETE CASCADE cambiaria eso en silencio. Si algun dia se quiere que
  -- borrar a alguien borre su medicion, que sea una decision escrita y no un
  -- efecto de haber puesto la FK "obvia".
  usuario TEXT NOT NULL,
  evento  TEXT NOT NULL,
  datos   JSONB
);
CREATE INDEX IF NOT EXISTS eventos_usuario_t ON plataforma.eventos (usuario, t DESC);
CREATE INDEX IF NOT EXISTS eventos_evento    ON plataforma.eventos (evento);

-- La marca de agua del cargador, por BYTE y no por contenido. Dos eventos
-- identicos en el mismo milisegundo son posibles —el mismo usuario, el mismo
-- tipo, sin datos—, asi que una clave unica sobre (t, usuario, evento, datos)
-- perderia uno de los dos y la medicion quedaria corta sin que nadie lo note.
CREATE TABLE IF NOT EXISTS plataforma.carga_eventos (
  archivo TEXT PRIMARY KEY,
  bytes   BIGINT NOT NULL DEFAULT 0,
  lineas  BIGINT NOT NULL DEFAULT 0,
  ultima  TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS plataforma.encuestas (
  usuario     TEXT PRIMARY KEY,
  -- JSONB y no una columna por pregunta: PREGUNTAS (web/src/metricas.mjs:61-94)
  -- es un formulario definido en codigo y la validacion se queda en
  -- guardarEncuesta (:171-203). Asi los mensajes de error no cambian ni una coma
  -- y no hay que tocar ningun test.
  respuestas  JSONB NOT NULL,
  primera     TIMESTAMPTZ NOT NULL,
  actualizada TIMESTAMPTZ NOT NULL
);
