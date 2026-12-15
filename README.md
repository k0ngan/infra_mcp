# Plataforma de estudio sobre el MCP de Canvas

Proyecto semestral de **INFB6074 — Infraestructura para Ciencia de Datos**, UTEM 2026-2.

[Informe final](docs/informe-final.pdf) · [Presentación](docs/presentacion-final-INFB6074.pptx) · [Guion y reproducción](docs/demo-INFB6074.md) · [Evidencias](docs/evidencias/)

**Autor:** Francisco Alejandro Pinto Abraham, sección 491. La entrega de INFB6074 integra la Biblioteca Pública UTEM, que permite buscar y consultar recursos publicados, y la Página de Estudio, que sincroniza material privado por usuario y genera guías PDF con citas.

Para administrar PostgreSQL en este equipo, ejecutar `npm run preparar` y `docker compose --profile admin up -d pgadmin`. pgAdmin se abre en `http://127.0.0.1:5050` con el usuario `admin@utem.cl`. La clave se guarda en `secretos/pgadmin.pass`. La conexión **UTEM · Biblioteca y Estudio** abre la base `plataforma`, con los esquemas `biblioteca`, `plataforma` y `estudio`. El puerto de PostgreSQL permanece dentro de Docker.

[![tests](https://github.com/k0ngan/infra_mcp/actions/workflows/test.yml/badge.svg)](https://github.com/k0ngan/infra_mcp/actions/workflows/test.yml)

> Ese badge está en rojo y no es por las pruebas: **GitHub Actions no las está corriendo**, porque
> la cuenta tiene un bloqueo de facturación y los trabajos no llegan a arrancar («the job was not
> started because your account is locked due to a billing issue»). Nunca ha corrido en este repo.
> El 10 de diciembre se ejecutaron 203 pruebas en local con `npm test`, todas aprobadas.

Lee Canvas con el MCP que ya está escrito, ordena el material en **un vault de Obsidian por
usuario** y arma **guías de estudio en LaTeX que compila a PDF**. Un modelo local sobre Ollama
redacta la prosa; todo lo demás es código determinístico.

En las **guías** ese reparto no es un adorno de diseño: **el código elige qué material entra y
qué citas lleva cada sección, y el modelo solo redacta**. Así la herramienta que escribe la guía
puede validar cita por cita —y falla si una no corresponde a material sincronizado— sin que eso se
convierta en una fuente constante de errores. Si el material no cubre el tema, la guía lo dice en
vez de rellenarlo.

El **ayudante del chat** ya no funciona así, y el por qué está contado largo más abajo en
«[El ayudante decide qué leer](#el-ayudante-decide-qué-leer)»: ahí el código hace la primera
búsqueda y después el modelo decide si le falta material y va por más, dentro del vault y de ese
ramo. Lo que no cambió es lo que se puede comprobar: las citas se validan contra el material que
de verdad llegó al prompt, y la pantalla muestra qué fue a buscar.

> La idea original era darle las herramientas del MCP a un agente para que decidiera cuál llamar.
> No se pudo con el modelo de entonces, y queda escrito por qué en `web/src/agente.mjs`:
> `llama3.1:8b` sobre Ollama 0.21.2 no emite `tool_calls`.
>
> Los modelos que usa ahora sí las emiten, así que el canal volvió — y en el chat es el camino
> normal, no un experimento detrás de una bandera. Lo que un modelo puede ver sigue siendo un
> subconjunto estricto y más corto de lo permitido (`HERRAMIENTAS_DEL_AGENTE`): nada de
> `canvas_sync_*` ni `canvas_download_*`, que son minutos de red que nadie pidió, y tampoco
> `canvas_write_study_guide`, porque toda la auditabilidad de una guía depende de que las citas
> las escriba el código. En el bucle del chat la lista es todavía más corta: **una** herramienta,
> `canvas_study_sources`, que lee el disco. Hay pruebas que lo verifican.

**Hacia Canvas no sale nada que no hayas confirmado tú.** Durante un buen rato esto decía «nunca
escribe en Canvas», y era más fácil de prometer: `canvas_submit_assignment` estaba prohibida y
listo. La pantalla ahora permite entregar, así que la regla se volvió más estrecha en vez de
desaparecer. Entregar una tarea no se deshace y en varios ramos consume un intento, y eso está
defendido en cuatro capas que no se pisan entre sí:

1. **Dos pasos, y el primero lo exige el MCP.** `canvas_submit_assignment` sin `confirm: true`
   solo valida y devuelve el plan. La pantalla muestra *eso* —la tarea real, el vencimiento, el
   envío previo, el archivo— y recién con un segundo clic entrega. No es una confirmación
   inventada por la plataforma: son los datos que contestó Canvas.
2. **Lo que confirmas es exactamente lo que viste.** Si cambias de tarea, de archivo o de
   comentario después de revisar, la confirmación se invalida y hay que revisar de nuevo. El
   error que esto previene —revisar la tarea 3 y confirmar la 4— es el único que no se puede
   reparar después.
3. **El archivo solo puede salir de tu carpeta.** `CANVAS_UPLOAD_DIR` apunta a una carpeta por
   usuario y el MCP rechaza cualquier ruta de fuera. Antes no se declaraba, y eso era la
   garantía; declararla acotada da una garantía distinta, no menos: una entrega solo puede llevar
   un archivo que esa persona subió por la pantalla, nunca una ruta arbitraria del disco ni la
   tarea de otro.
4. **El modelo nunca la ve.** No está en `HERRAMIENTAS_DEL_AGENTE`, y `llamar()` la rechaza salvo
   que quien llama lo pida explícitamente, así que una ruta nueva no puede entregar por descuido.
   Entregar lo decide una persona, siempre.

Hay catorce pruebas sobre esto en `test/entregas.test.mjs`, y lo que verifican no es que funcione
—eso se ve usándolo— sino que no se entregue sin confirmar, que un nombre con `../` no saque el
archivo de su carpeta, que nadie entregue el archivo de otro y que una extensión que Canvas no
acepta se rechace diciendo cuáles sí. La lista de extensiones la decide el MCP (`.pdf`, `.sql`,
`.pbix`) y esta plataforma **no la amplía**: si una tarea pide otro formato, lo dice y se entrega
a mano.

## Cómo se levanta

```bash
npm run up       # levantar -> http://127.0.0.1:8080
npm run logs     # ver que hace
npm run down     # bajar
```

Eso es todo: `up` prepara las carpetas, construye la imagen si hace falta y deja el contenedor
corriendo. **`down` no borra nada tuyo** — el material, las guías, los usuarios y las cookies de
Canvas viven en el disco del anfitrión, montados como volúmenes; lo único que se va es el
contenedor.

**Hace falta Docker y nada más.** Hasta hace poco acá decía que además hacía falta Ollama
corriendo en el anfitrión, y la razón era buena: meter los pesos en la imagen serían gigas que ya
están en el disco, y de paso le quitaría la GPU. El problema es que si nadie lo había arrancado en
Windows, la pantalla cargaba igual y lo que fallaba era el chat y las guías, sin que el motivo
apareciera en ninguna parte.

Ahora el modelo es un contenedor más (servicio `ollama`), y las dos razones de antes dejaron de
aplicar:

- **Los pesos no se copian, se montan.** La carpeta `~/.ollama` del anfitrión entra al contenedor
  como volumen, así que los 39 GB bajados son los mismos 39 GB y la imagen no engorda ni un byte.
  `ollama pull` sigue funcionando desde los dos lados, porque es la misma carpeta.
- **La GPU sí pasa.** El runtime `nvidia` ya viene registrado en Docker Desktop sobre WSL2, así
  que `gpus: all` le entrega la tarjeta. Comprobado en esta máquina: `ollama ps` dentro del
  contenedor dice `100% GPU`, con la RTX 3070 en 6723 de 8192 MiB.

**Lo que sí costó, dicho con el número:** la primera carga del modelo pasó a tardar ~159 s en vez
de segundos, porque leer 6,6 GB por un bind-mount de Windows va a unos 41 MB/s (virtiofs). En
caliente responde en 613 ms, igual que antes, y con `keep_alive` de 15 minutos eso se paga una vez
por rato de uso. Como una guía son varias llamadas seguidas, se amortiza. Si algún día estorba, la
salida está anotada en el `docker-compose.yml`.

### La base de datos

Hasta hace poco esta plataforma no tenía ninguna. Los usuarios y sus hashes eran un JSON, las
sesiones otro, la medición de adopción un JSONL, las encuestas un tercer JSON, y el subsistema de
la biblioteca llevaba **tres SQLite distintas**. Cinco formas de guardar cosas, ninguna con
esquema declarado.

Ahora hay **un solo motor, Postgres**, y dos servicios nuevos:

- **`postgres`** — la base. No publica el 5432 **a ninguna parte**, ni a `127.0.0.1`: aquí van
  hashes de contraseña y el rastro de adopción de compañeros de curso. Para mirarla,
  `docker compose exec postgres psql -U plataforma -d plataforma`.
- **`datos`** — el único servicio que habla SQL, en Python con psycopg. Existe por una razón
  concreta: `package.json` declara **una sola dependencia de npm** y este README defiende esa
  promesa como media nota del ramo. Un cliente de Postgres en Node la rompería. Así que el cliente
  vive aquí y Node le habla por HTTP con el `fetch` que ya trae. Es el mismo reparto que
  `biblioteca/busqueda.py` ya usaba.

**No hay ningún endpoint que reciba SQL.** Cada ruta es una sentencia fija parametrizada. Un
`POST /sql` sería más corto de escribir y convertiría el servicio en una inyección de SQL con
autenticación.

Los dos corren en una red `internal: true`: alcanzan la base sin ganar salida a Internet. Está
comprobado — un `urlopen` a Internet desde `datos` falla.

**Los secretos no son variables de entorno.** La clave de la base y el token del servicio van en
`secretos/postgres.pass` y `secretos/datos-token`, que `npm run preparar` genera al azar la primera
vez. El motivo es que una variable con un secreto adentro queda a la vista en `docker inspect` y en
`docker compose config`. `secretos/` no se versiona, igual que las cookies de Canvas.

#### Las migraciones

No hay framework y no se le va a agregar uno. Son archivos numerados en `datos/esquema/` y un
runner de cuarenta líneas en `datos/migrar.py`, que hace tres cosas que el único precedente del
repo —el `ALTER TABLE` condicional de `biblioteca/cuentas.mjs:31-33`— no hacía:

1. Deja rastro de lo aplicado, en `migracion.aplicadas`.
2. **Se niega a arrancar si alguien editó una migración ya aplicada**, diciendo qué archivo y qué
   hashes. Los archivos son append-only; esto es lo que hace esa regla verificable en vez de un
   acuerdo de palabra.
3. Toma un lock, así que dos arranques simultáneos no se pisan.

Y una que sale gratis por estar en Postgres: **el DDL es transaccional**. Una migración a medias no
existe. Con SQLite eso no era cierto.

Lo que **no** se usa es `/docker-entrypoint-initdb.d` para el esquema. Esa carpeta corre solo
cuando el volumen nace vacío, así que funcionaría la primera vez y nunca más, y el segundo cambio
de esquema pasaría en silencio. Ahí va únicamente lo que de verdad es inicialización: las
extensiones `unaccent` y `pg_trgm`.

#### Usuarios y sesiones

Los usuarios viven en Postgres y `usuarios.json` **no se borró**: es un espejo vivo. Cada escritura
va a los dos lados —la base primero, porque es de donde se lee; si falla, no se toca el archivo y no
queda nada a medias—. Apagar la base no hace desaparecer a nadie, y el camino `npm start` sin Docker
sigue funcionando.

La migración es de una pasada y se puede ver antes de aplicarla:

```bash
docker compose exec web node scripts/migrar-usuarios.mjs --dry-run   # muestra a quién subiría
docker compose exec web node scripts/migrar-usuarios.mjs             # lo aplica
```

**El reparto entre archivo y base no es estético.** La *configuración* —`canvas_base_url` y la ruta
del `mcp_canvas`— se queda siempre en el archivo; solo las *personas* van a la base. El motivo es
que `servidor.mjs` carga la configuración **antes de escuchar** y mata el proceso si falla: si la
ruta del MCP viviera en la base, una base lenta dejaría de ser un arranque lento y pasaría a ser un
`restart: unless-stopped` en bucle.

Aun así, el arranque reintenta diez veces y, si la base nunca llega, **arranca igual** con los
usuarios del archivo y lo dice en el log, nombrando de dónde salieron de verdad. Comprobado
apagando Postgres: la plataforma responde, el login funciona y no hay bucle.

**Los tokens de sesión ya no se guardan en claro.** Se guarda su SHA-256, en el archivo y en la
base. El token son 32 bytes al azar que viven solo en la cookie del navegador, así que no hace
falta un hash lento: solo hacía falta no tenerlos escritos. Antes, un respaldo de la base habría
sido un juego de cookies vivas con las que entrar como otra persona.

Eso trajo un detalle que costó ver y que vale contar: las claves del formato viejo eran tokens y
las nuevas son huellas, y **las dos cosas son 64 caracteres hexadecimales**. No se distinguen
mirándolas. La primera versión leyó un archivo viejo como si fueran huellas y metió tokens en claro
en una columna llamada `token_sha`. Por eso el archivo ahora declara su formato y uno sin versión se
descarta entero. El costo es que al actualizar **todos entran una vez más**, y es lo correcto: esas
sesiones estaban guardadas en claro.

Las cookies de Canvas **no se movieron**. El MCP las lee por ruta, así que meterlas en la base
obligaría a escribirlas a un temporal antes de cada llamada: el mismo archivo, más una copia, más
una fila con la cookie de alguien dentro de un respaldo de base de datos. Peor en privacidad y más
complicado.

#### Las cuentas de colaboradores

Eran la tercera SQLite, con el `node:sqlite` que viene en Node 24. Ahora están en Postgres y
`biblioteca/cuentas.mjs` le habla al servicio de datos por HTTP — este contenedor tampoco gana
dependencias de npm.

```bash
docker compose exec biblioteca-aportes node migrar-cuentas.mjs --dry-run
docker compose exec biblioteca-aportes node migrar-cuentas.mjs
```

**El scrypt se quedó donde estaba.** Los parámetros de esta puerta no son los de la plataforma
—`N=32768` contra `N=16384`— y tenerlos en dos lenguajes es la forma de que se desincronicen sin
que nadie se entere. Lo que viaja por el socket es el `salt` y el `hash`; la contraseña en claro no
sale de ese proceso y la comparación en tiempo constante sigue siendo la misma línea de antes. Nadie
tuvo que cambiar su clave: los hashes pasaron tal cual.

Tres detalles del esquema que se copiaron en vez de mejorarse, y conviene saber por qué:

- **`salt` y `hash` son `TEXT`, no `BYTEA`**, porque en SQLite se guardaban en hexadecimal. Y las
  fechas son `BIGINT` de milisegundos, no `TIMESTAMPTZ`, porque eran `Date.now()`. Lo prolijo habría
  sido convertir, y convertir en los dos sentidos en cada llamada habría cambiado el orden del
  `ORDER BY` de `authenticate()` y la forma de lo que imprime el comando de solicitudes. Una
  migración tiene que ser invisible.
- **El índice de `correo` NO es único.** `authenticate()` ordena por verificación en Canvas y
  **recorre varias filas del mismo correo** probando la contraseña en cada una: dos cuentas con el
  mismo correo son un estado posible y hay que poder entrar con la que corresponda. El `UNIQUE`
  «obvio» habría roto el inicio de sesión.
- **El `INSERT … WHERE NOT EXISTS` se tradujo literal**, sin cambiarlo por un `ON CONFLICT`: la
  condición no es sobre la clave primaria sino sobre el correo, que a propósito no tiene índice
  único.

El cambio dejó asíncronas cuatro funciones que antes no lo eran, y eso obligó a poner `await` en
`aportes.mjs`. Dos de esos cuatro habrían sido defectos silenciosos: el folio de una solicitud de
privacidad se habría devuelto como `[object Promise]`, y la versión de términos aceptada se habría
guardado como una promesa en la sesión.

`biblioteca.sqlite` se conserva y su volumen se sigue montando: es el respaldo.

#### `archivo.sqlite` se fue, y no a Postgres

Era la última SQLite del proyecto y la regla es un solo motor, así que se aplicó. Pero **no se
movió a Postgres**, y conviene decir por qué, porque el camino obvio era el equivocado.

Mandarla a Postgres costaba exactamente lo que la fase anterior consiguió evitar:
`biblioteca-archivo` tendría que perder su `network_mode: none`, que es lo que garantiza que el
contenedor que toca material sin filtrar no tiene a dónde mandarlo. Y encima su bucle hace un alta
por ítem dentro de un bucle por curso, con el ciclo corriendo cada 60 s: sobre HTTP serían miles de
peticiones por vuelta.

El punto es que **eso no era una base de datos**. Era contabilidad de proceso —a qué archivo ya le
vi la huella, qué versión ya archivé— sobre unos pocos miles de registros, consultada sólo por el
proceso que la escribe. Lo que sí es consultable ya vive en Postgres: `publish()` deja
`catalogo.json` ya filtrado y `datos/cargar_indice.py` lo carga en el índice.

Así que `biblioteca/estado.py` tiene esa contabilidad en memoria y la persiste como **un solo JSON
con su formato declarado**, escrito de forma atómica al cerrar cada ciclo, que es donde antes iba el
`commit`. Los 749 MB de blobs siguen direccionados por SHA-256 en disco, que es donde tienen que
estar: no entran a Postgres ni como `bytea` ni como objetos grandes. El contenedor conserva su
`network_mode: none`.

El JSON se descarta entero si trae otro formato, igual que el archivo de sesiones. Reconstruirlo es
trabajo del ETL, que vuelve a recorrer los vaults: lo que cuesta es una vuelta más lenta, no los
datos. **Mientras el material siga en los vaults**, que es la parte que la primera versión de este
párrafo daba por hecha.

Al estrenar el JSON no era el caso. Con `--solo-docentes` el único vault que se recorre es el buzón
de aportes, así que la contabilidad se reconstruyó con los 4 ramos que había ahí ese día en lugar de
los 27 que estaban publicados: el catálogo pasó de 758 documentos a 134. La SQLite seguía intacta en
el volumen privado —27 cursos, 1873 versiones, 1257 vistas previas— y los blobs también, así que
reponerlo fue leer el respaldo:

```bash
docker compose stop biblioteca-archivo    # su bucle guarda el estado al cerrar cada vuelta
docker compose run --rm biblioteca-archivo python -B /biblioteca/migrar-archivo.py --dry-run
docker compose run --rm biblioteca-archivo python -B /biblioteca/migrar-archivo.py
docker compose up -d biblioteca-archivo
```

`biblioteca/migrar-archivo.py` pasa las seis tablas al JSON, deja el histórico en el orden en que se
archivó y reencola detrás lo que el ETL vivo hubiera escrito. Es idempotente y no toca la SQLite,
que queda como respaldo igual que la de cuentas. La vuelta siguiente es lenta porque hay que volver
a componer las vistas previas que la poda del catálogo había borrado del volumen público; los blobs
están, así que no se baja nada de Canvas.

La otra mitad de la lección quedó en el código: **el filtro docente ya no descarta en silencio**. Un
`Material.json` escrito por el MCP antes de que grabara `origen_biblioteca` sacaba el ramo completo
del catálogo sin que nada lo dijera. Ahora el archivador cierra la vuelta diciendo cuántos ítems
dejó fuera, por qué motivo y en cuántos cursos, y qué hacer con ellos:

```
Cursos: 27. Recursos: 1432. Versiones: 1873. Públicos: 758.
Material docente sin archivar en 9 curso(s): 1 sin el adjunto descargado, 156 sin procedencia
docente. Vuelve a sincronizarlos desde el formulario de aportes.
```

Un efecto de borde que vale declarar: `archivo.py` **ya no escribe `busqueda.sqlite` en cada
vuelta**. Desde que el índice consultable es Postgres, ese FTS5 sólo sirve para medir la paridad, y
construirlo cada 60 s era trabajo que nadie consumía. Ahora se pide:

```bash
docker compose --profile paridad run --rm biblioteca-indice-paridad   # reconstruye el FTS5
docker compose --profile paridad up -d biblioteca-busqueda            # levanta el buscador viejo
docker compose exec web node scripts/paridad-busqueda.mjs             # npm run paridad-busqueda
```

El buscador de SQLite no se jubiló: sigue siendo la vara con que se mide y el camino de vuelta.

#### Una decisión que vale declarar

`plataforma.eventos` **no** tiene clave foránea a `usuarios`, aunque sea la que uno pondría de
entrada. Hoy `eliminarUsuario` borra al usuario y el registro **conserva sus eventos**; un
`ON DELETE CASCADE` cambiaría eso sin que nadie lo decidiera. Si algún día se quiere que borrar a
alguien borre su medición, que sea una decisión escrita y no un efecto de haber puesto la foránea
obvia.

### Biblioteca pública UTEM

La biblioteca se puede abrir en `http://127.0.0.1:8080/biblioteca/`. El servicio público, incluido el formulario de aportes, escucha en `http://127.0.0.1:8788`. Se puede buscar y filtrar por ramo, semestre y tipo. El visor abre PDF en la página, muestra las hojas de Excel y CSV como tablas y presenta Word, PowerPoint, SQL y código como texto.

El archivador combina archivos, páginas de curso y enunciados de distintos semestres que ya están en el archivo histórico. Los aportes nuevos llegan mediante el MCP, que verifica qué archivos subieron docentes y consulta los enunciados publicados. Las entregas de estudiantes quedan fuera de esa sincronización. El catálogo agrupa los archivos idénticos por SHA-256 dentro de cada ramo y conserva sus títulos alternativos y semestres. El archivo único `/privado/Catalogo.md` lista las rutas y etiquetas de todo el catálogo. Las consultas paginadas y el grafo leen un índice en Postgres, separado de los archivos privados; antes era SQLite con FTS5 y el porqué del cambio está más abajo. El archivador tampoco guarda ya su propia contabilidad en SQLite.

#### El índice dejó FTS5 y pasó a Postgres

La búsqueda era SQLite con FTS5. Ahora es `tsvector` sobre Postgres, y **no es un reemplazo
equivalente**: lo que cambió está medido, no supuesto. El script que lo mide:

```bash
docker compose --profile paridad up -d biblioteca-busqueda   # levanta el buscador viejo
docker compose exec web node scripts/paridad-busqueda.mjs    # npm run paridad-busqueda
```

Corre **84 comparaciones** —28 consultas por 3 vistas— y verifica que coincidan el total, el
conjunto completo de resultados paginando, las opciones de cada faceta y los conteos de las
relaciones. El orden se mide aparte y se reporta.

**Lo que coincide exacto:** las 84 comparaciones salvo tres, y las tres son la misma consulta: la
letra `z` sola. Ahí SQLite encuentra 73 y Postgres 79 — seis documentos de ~2500, un 0,24%. No es un
problema general de prefijos de una letra, porque `a` coincide exacto en sus 549 resultados; los
tokens que activan la diferencia (`zz`, `zrz`, `zexz`, `z0`) son basura de extracción de PDF. Se dejó
medido en vez de perseguirlo: nadie busca una letra suelta.

**Lo que cambió a propósito: el orden.** De las 501 posiciones comparadas en los primeros diez
resultados, coinciden 70 (14%). FTS5 ordena con BM25, que tiene IDF —una palabra rara pesa más que
una común— y `ts_rank_cd` es densidad de cobertura y **no tiene IDF**. Recuperar BM25 de verdad
pediría una extensión (`rum`, `pg_search`), y eso es otra decisión. Se conserva sí el peso relativo
del título sobre el cuerpo, que es el `4.0` contra `1.0` del `bm25` original.

**Dos cosas que hubo que arreglar y vale contar**, porque las encontró la comparación y no se habrían
visto de otro modo:

- **La tokenización de los números.** El parser de texto de Postgres trata `2025-2` como un
  compuesto con reglas propias; el `unicode61` de FTS5 lo parte en `2025` y `2`. La consulta «2025»
  daba 187 contra 175, y «1» daba 428 contra 348. Se arregló indexando el mismo flujo de tokens que
  produce `words()` —la función que ya tokeniza la consulta—, así los dos lados usan la misma regla
  **por construcción y no por coincidencia**.
- **La vista de ramos respondía 503 en todas sus consultas.** El `FROM` y el `WHERE` se estaban
  pegando antes de meter los `JOIN`, lo que da `FROM … WHERE … JOIN …` y es sintaxis inválida. El
  original los mantenía separados justo por eso.

**Lo que mejoró.** El índice ya no se reconstruye destruyendo el anterior. Se arma una generación
nueva que ningún lector ve —todos filtran por `vigente`—, una transacción la promueve, y los lectores
en vuelo conservan su snapshot por MVCC, que es la propiedad que daba el `immutable` del archivo. Se
guarda la generación anterior: **el índice ganó vuelta atrás, que antes no tenía.** Un índice
parcial único sobre `vigente` hace imposible por construcción que haya dos a la vez.

**Y `biblioteca-archivo` conservó su `network_mode: none`.** Era el costo que el plan daba por
inevitable, y no lo era: `publish()` ya deja `catalogo.json` —la salida *ya filtrada*— en el volumen
compartido, así que el cargador del índice es un proceso aparte que lee ese archivo y nunca ve
`/privado`. El contenedor que toca el archivo privado sigue sin red; el que tiene red solo ve lo que
ya era público.

El buscador de SQLite sigue en el repositorio, detrás del profile `paridad`. No se jubiló: es con lo
que se mide, y es a donde volver si el de Postgres resulta peor en uso real.

El catálogo se genera automáticamente a partir de archivos académicos y de secciones publicadas de los cursos. El filtro deja fuera las entregas, las notas personales, las listas de estudiantes y el material que identifica como calificaciones o credenciales. El servidor público recibe el catálogo y sus vistas previas. El índice privado se consulta con `docker compose exec biblioteca-archivo python -B /biblioteca/archivo.py --listar`.

En **Iniciar sesión**, el colaborador crea una cuenta con correo `@utem.cl`, clave propia y confirmación de la clave. Al registrarse, acepta los términos y condiciones para aportar. Con la sesión iniciada puede conectar Canvas. El servicio verifica el correo del perfil, mantiene la cookie de Canvas temporalmente en memoria y permite elegir ramos y confirmar el permiso antes de publicar. El puente al MCP permite únicamente tres herramientas de consulta y restringe las peticiones a GET. Los aportes usan un manifiesto por ramo y un almacén de adjuntos por contenido.

La política de privacidad está publicada en `/biblioteca/privacidad.html`. Las cuentas, hashes, autorizaciones y solicitudes viven en el esquema `biblioteca` de Postgres; el volumen `cuentas-biblioteca` quedó como respaldo de la migración. Para revisar los folios desde el servidor, ejecuta `docker compose exec biblioteca-aportes node /srv/cuentas.mjs solicitudes`.

Además, cada solicitud **se avisa por correo**. Antes solo quedaba la fila, así que la pantalla prometía revisión bajo la Ley 19.628 y esa promesa dependía de que alguien se acordara de correr el comando. Ahora el servicio `biblioteca-avisos` (`biblioteca/avisos.py`, `smtplib` de la biblioteca estándar) manda el folio, el tipo, el contacto y el detalle a la casilla de `PLATAFORMA_AVISOS_DESTINO`.

Ese servicio es un contenedor aparte y no una función dentro de `datos`, por la misma razón que ya estaba escrita para el buscador: `datos-red` es `internal: true` y ahí circulan hashes de contraseñas, así que el servicio con la base sigue sin salida a Internet y el que manda correo no conoce la base. El destinatario está en la configuración del contenedor y nunca en la petición: si viniera en el cuerpo, un formulario público sería un relay abierto. Si el correo falla, la solicitud ya está guardada y el log de `biblioteca-aportes` nombra el folio que se quedó sin aviso. La revisión y la respuesta corresponden a la administración. Para retirar una vista pública, agrega su ruta exacta `/biblioteca/datos/vistas/…` a una lista JSON en `biblioteca/retiros.json`. El siguiente ciclo del archivador la retira del catálogo y del servicio público.

Para compartir la biblioteca por Internet, usa `docker compose --profile publico up -d biblioteca-tunel`. El enlace HTTPS aparece en `docker compose --profile publico logs biblioteca-tunel` y cambia si se vuelve a crear el túnel.

### Modelo por Tailscale

Para usar un servidor de modelos compatible con Chat Completions, configura
`PLATAFORMA_MODELO_URL` con su URL base `/v1`. La plataforma consulta `/models`
y selecciona automáticamente un modelo si el catálogo tiene uno solo. Si
hay varios, define `PLATAFORMA_MODELO_REMOTO` con el ID exacto. Esta conexión usa
la búsqueda de fuentes que hace la plataforma antes de llamar al modelo.

### Cloudflare Tunnel

La primera vez, crea la red con `docker network create proyecto-semestral_tunel-red`.
Luego `docker compose --profile cloudflare up -d entrada-publica` levanta el
origen `http://web:80` en esa red. Conecta el contenedor de Cloudflare a la
misma red para servir la plataforma y la biblioteca por el mismo
dominio. El acceso público usa HTTPS y el proxy marca la cookie de sesión con
`Secure`. Si hay otra red con un servicio llamado
`web`, el conector debe resolver ese nombre únicamente en la red del proyecto.

### Sin Docker

```bash
npm ci
npm start                        # http://127.0.0.1:8080
```

Node 18 o superior. **Una sola dependencia**: el MCP de Canvas, fijado por commit en
`package-lock.json`, y que tampoco tiene dependencias propias. No hay paso de compilación y el
frontend es HTML, CSS y JS a mano.

Esa dependencia es nueva y es a propósito. Antes el MCP se buscaba en una carpeta hermana del
disco (`../utem/Pruebas/mcp/mcp_canvas`), que existe en una sola máquina: clonar el repositorio y
correrlo no funcionaba, por más que el proyecto presumiera de «ambiente reproducible». Si esa
carpeta está, se sigue usando para desarrollar; si no, se usa el paquete instalado.

Aquí sí hace falta tener **LaTeX** instalado (MiKTeX o TeX Live) con `pdflatex` en el PATH; en la
imagen ya viene. Si no está, la plataforma no se cae: la guía queda en Markdown y en `.tex`, y la
pantalla dice por qué no hay PDF.

### Lo que comparten las dos formas

`usuarios.json` y `vaults/`, que son los mismos archivos del disco. Lo que no comparten por
defecto son las cookies de Canvas: el contenedor las guarda en `secretos/` y Windows en
`%LOCALAPPDATA%`. Si quieres que sean las mismas, declara `PLATAFORMA_COOKIES=secretos` también
fuera de Docker.

**Las rutas de `usuarios.json` se entienden desde la raíz del proyecto.** Por eso `"vault":
"vaults/franpintoabraham"` significa lo mismo en Windows y dentro del contenedor, y da igual
desde qué carpeta se lance el proceso. Una ruta absoluta sigue funcionando, pero amarra la
configuración a una máquina.

La primera vez no hace falta configurar nada: la pantalla de acceso detecta que no hay usuarios y
pide crear el administrador. Ahí mismo se puede apuntar a un vault de Obsidian que ya exista; si
se deja en blanco, se crea uno vacío en `vaults/<identificador>`.

Las variables de entorno están todas en `.env.example`, con lo que hace cada una. Ninguna es
obligatoria.

El servidor escucha solo en `127.0.0.1` salvo que se declare `PLATAFORMA_HOST` a propósito: la
plataforma guarda sesiones de Canvas de personas reales y no se expone a la red por accidente.

### Qué hay dentro de la imagen

Node fijado y la instalación mínima de LaTeX que compila las guías (`texlive-latex-base`,
`-recommended`, `-lang-spanish`, `-fonts-recommended` y `lmodern`: 816 MB). `texlive-latex-extra`
se deja fuera a propósito, son cientos de megas más, y por eso el documento no usa `enumitem` ni
`booktabs`. El MCP entra por `npm ci`.

El código va **horneado en la imagen**, no montado, para que lo que se prueba sea lo que se
construyó. Después de tocar código hay que reconstruir, que es lo que hace `npm run up`.

Lo que sí se monta, porque es tuyo y tiene que sobrevivir a `down`:

| En el disco | En el contenedor | Qué guarda |
|---|---|---|
| `vaults/` | `/app/vaults` | el material sincronizado y las guías |
| `secretos/` | `/app/secretos` | las cookies de Canvas y las sesiones abiertas |
| `usuarios.json` | `/app/usuarios.json` | los usuarios y los hashes de sus contraseñas |
| `metricas/` | `/app/metricas` | el registro de uso y las respuestas de la encuesta |
| `entregas/` | `/app/entregas` | los archivos subidos para entregar, una carpeta por usuario |

`usuarios.json` tiene que existir **antes** de levantar: un bind mount cuyo origen no existe
Docker lo crea como carpeta, y entonces el servidor muere con un error que no explica nada. De
eso se encarga `npm run preparar`, que `npm run up` ya llama.

## Usuarios

El modelo es el del proyecto ODS: **correo y contraseña, sesión de servidor y roles**
(`admin` y `estudiante`). Dos diferencias, las dos a propósito:

- ODS deriva la contraseña con bcrypt por passlib. Aquí la única dependencia es el MCP, así que se
  usa **scrypt**, que viene en el núcleo de Node y es una función de derivación dura en memoria.
  Lo que no se hace es inventar un hash propio ni usar sha256 pelado.
- La sesión es un **token opaco al azar guardado en el servidor**, entregado en una cookie
  `HttpOnly; SameSite=Strict`. Cerrar sesión la invalida de verdad, y el JavaScript de la página
  nunca puede leer el token.

Un administrador crea usuarios desde la pantalla Usuarios; cualquiera puede registrarse solo desde
la pantalla de acceso, porque el servidor escucha en localhost y quien llega ahí ya está sentado
frente a la máquina. Si alguna vez se publica a una red, `PLATAFORMA_REGISTRO=cerrado` lo cierra.

Un correo equivocado y una contraseña equivocada devuelven **el mismo mensaje**: decir cuál de los
dos falló le regala al que prueba la mitad de la respuesta.

### Un vault por usuario

El MCP no necesitó ningún cambio. `loadConfig(env)` recibe el entorno como argumento y
`createHandler(config)` recibe la configuración ya armada, así que **un usuario no es más que un
entorno distinto**, y dos usuarios nunca comparten estado porque nunca comparten configuración.

Y el usuario con el que se trabaja **sale siempre de la sesión, nunca de un parámetro de la URL**.
Es la diferencia entre «elige con qué vault trabajar» y «entra al tuyo»: con el usuario en la
query, cualquiera leería el material de otro cambiando una palabra.

### La cookie de Canvas

Es una credencial aparte de la cuenta de la plataforma, y se pega en su propia pantalla. **Ese
camino no pasa por el modelo**: guardar una credencial es una operación de dos líneas y meter un
LLM en el medio solo agregaría una forma nueva de equivocarse con la sesión de otra persona.

- Vive **fuera del repositorio**, en
  `%LOCALAPPDATA%\plataforma-estudio\<usuario>\canvas_session` salvo que `usuarios.json` declare
  otra ruta.
- **Nunca se devuelve por la API** ni se escribe en el log ni en el vault. Solo se informa si
  existe, cuánto pesa y cuándo se guardó.
- Al reemplazarla, la anterior queda al lado como `.anterior`: pegar algo mal no puede dejarte
  sin la sesión que sí servía.
- Después de guardarla se prueba contra Canvas y se informa el resultado tal cual. Si Canvas la
  rechaza, lo dice; no se inventa un «guardado con éxito» cuando la sesión sigue muerta.
- **Cada quien pega la suya.** Un administrador tampoco toca la credencial de otro.

El MCP relee el archivo en cada petición, así que no hay que reiniciar nada.

## El ayudante decide qué leer

Preguntas sobre un ramo y contesta con tu material. Lo que cambió es quién elige ese material.

Antes era una sola búsqueda fija, y el defecto se veía con cualquier pregunta de varias partes.
Esta conversación es real, con el ramo de cálculo en varias variables:

> **Tú** — pero qué entró en la prueba 1 y 2, ve la programación y dime qué falta y qué va a entrar
>
> **Ayudante** — Los contenidos a evaluar para la segunda prueba son: derivadas parciales, regla de
> la cadena, derivada parcial implícita y extremos sin restricción (anuncio:132230).
>
> **Tú** — ve la programación
>
> **Ayudante** — Los contenidos a evaluar para la segunda prueba son: derivadas parciales, regla de
> la cadena, derivada parcial implícita y extremos sin restricción (anuncio:132230).

La pregunta tenía tres partes y contestó una; la otras dos desaparecieron sin que nada dijera que
faltaban. Y al pedirle la programación repitió la frase palabra por palabra, porque la búsqueda
salía de la pregunta sola, nunca de lo que ya había contestado. No era que el modelo fuera malo:
**no tenía forma de ir a buscar otra cosa.**

Ahora son tres etapas y la del medio es nueva:

1. **El código busca**, igual que antes: `canvas_study_sources` dos veces, una reservada a anuncios
   y tareas y otra general. Nunca se arranca con menos material que antes.
2. **El código reserva un cupo para la programación del ramo**, si la pregunta es de contenidos.
   Es el mismo criterio que ya tenía el cupo de los anuncios: «qué materia queda», «qué entró en la
   prueba 1», «qué falta» las contesta todas el calendario del ramo, y ninguna lo nombra, así que
   la búsqueda por términos no lo encuentra nunca. Se pide por `file_ids` y con el tema de la
   pregunta, para que las ventanas del documento caigan donde hay que leer.
3. **El modelo decide si le falta algo.** Ve lo que llegó —títulos y un asomo de cada fuente, no el
   texto completo— y el **catálogo del ramo**, que sale gratis: `canvas_study_sources` devuelve en
   `excluidas` todo lo que descartó, con su título y su cita, así que el modelo sabe qué documentos
   existen sin leer ninguno. Con eso separa la pregunta en partes, mira cuál no puede responder y
   pide búsquedas. El código las ejecuta y le muestra lo que trajeron. Hasta 3 vueltas, 6 búsquedas
   y un plazo total compartido.
4. **Cada documento largo se lee de a uno.** Una llamada al modelo por documento, con una pregunta
   estrecha: «copia literal lo que de este documento responde esto, o escribe NADA». Y como se le
   pide copiar, el código **comprueba que cada frase esté de verdad en el documento**: la que no
   calza se descarta, incluso si el modelo solo la «mejoró». Un resumen no se puede verificar; una
   cita sí.
5. **El modelo redacta** con todo lo acumulado, parte por parte, y lo que el material no cubra lo
   dice en vez de omitirlo.
6. **Un crítico lee lo escrito** y dice qué quedó afuera: una parte de la pregunta sin responder, o
   un dato que está en el material y la respuesta omitió (la fecha, el porcentaje, la sala). Si
   encuentra algo, hay **una** reescritura. Si la reescritura sale peor, se conserva la primera.

Los pasos 4 y 6 existen por una razón concreta: **el modelo es chico**. Con once bloques delante y
una pregunta de varias partes, un 4B contesta con la primera fila de tabla que reconoce. El mismo
modelo, con un documento y una pregunta, encuentra la frase; y con la pregunta «¿qué falta?»
detecta lo que se saltó al escribir. El andamio es código: el modelo hace una cosa a la vez.

Preguntando «con qué libro se estudia este ramo y en qué semana se pasa el hessiano», el rastro de
una respuesta de verdad se ve así: buscó `bibliografia`, le dijeron que eso ya lo tenía a la vista,
buscó `hessiano`, y contestó las dos partes — la semana 07 con su cita, y que ningún libro aparece
nombrado. Eso último también es una respuesta.

### Lo que el modelo NO decide

Que elija qué leer no lo convierte en un chatbot con internet:

- **Una sola herramienta**, `canvas_study_sources`, que lee el disco. Las otras tres de
  `HERRAMIENTAS_DEL_AGENTE` quedan fuera del bucle porque van a la API de Canvas, y una respuesta
  del chat no debería depender de que la cookie esté viva.
- **El ramo lo pone el código.** Si el modelo manda otro `course_id`, se ignora: preguntar por un
  ramo no puede terminar leyendo otro. El presupuesto de caracteres tampoco lo elige él.
- **Las citas se validan** contra el material que de verdad entró al prompt. Una clave inventada,
  una con el prefijo cambiado o un id pelado sin prefijo se borran antes de que los lea nadie.
- **Si algo falla** —Ollama caído, un plan ilegible, el plazo cumplido— se responde por el camino
  determinístico de antes. Lo peor que puede pasar es la respuesta que daba ayer.
- `PLATAFORMA_TOOLS=0` apaga el bucle, y un modelo cuyo perfil no emite `tool_calls` no entra ni
  con la bandera prendida.

Las **guías no cambiaron**: ahí el código sigue eligiendo el material y el modelo solo redacta,
porque la validación cita por cita de `canvas_write_study_guide` depende de eso.

### Lo que encontró probarlo contra el vault de verdad

Las 201 pruebas corren sin red y sin vault, así que no podían encontrar nada de esto. Salió de
correr el ayudante contra el material real, y queda escrito porque cada uno es un modo de fallar
que no se ve leyendo la respuesta:

- **El prompt traía una frase de ejemplo y el modelo la copió.** La regla «la parte que falte,
  dila, por ejemplo _de la programación no hay nada en tu material_» produjo exactamente esa frase
  —con la programación del ramo dentro del prompt. Las reglas van como condición, nunca como una
  frase lista para copiar.
- **El pie nombraba documentos que el modelo nunca vio.** La búsqueda traía 16 fuentes, al prompt
  entraban 11 por el presupuesto de caracteres, y «De tu material» listaba las 16. Ahora las citas
  son las de los bloques que entraron.
- **«No trajo nada nuevo» no es «no hay nada».** El modelo buscó `hessiano`, la búsqueda devolvió
  la programación —que lo tiene— pero esa fuente ya la había traído el código, así que el aviso
  decía «nada nuevo». El modelo lo leyó como ausencia y negó lo que tenía delante.
- **El recorte por fuente se comía justo el pasaje que contestaba.** El `.docx` de la programación
  son 5.300 caracteres en un solo pasaje, el tope por fuente son 1.800, y el recorte se quedaba con
  los primeros 1.800: las semanas 01 a 04. «SEMANA 07: Hessiano» se iba en el recorte, sin aviso.
  Ahora la ventana se corre a donde está lo buscado, y no a la primera aparición —«semana» está en
  el primer renglón de un calendario— sino a donde se cubren más términos distintos.
- **La respuesta se cortaba a la mitad.** Con varias partes que responder, 700 tokens no alcanzan;
  pasarse no da error, corta la frase. El bucle redacta con más aire y el prompt le pide no
  transcribir el calendario clase por clase.

Y una segunda vuelta, ya con la plataforma desplegada y con tres preguntas seguidas de un
estudiante de verdad. Ninguna de estas se veía en la primera:

- **Las notas de módulo le quitaban el lugar al documento.** Una nota de módulo no es materia: es
  una lista de enlaces al material. Pesaba más que un adjunto —de cuando los adjuntos no tenían
  texto extraído— así que a «cuál es la programación del curso» el ayudante contestaba «se
  encuentra en `Re_programacion_CVV.docx`». Nombrar un archivo que el estudiante ya ve en Canvas no
  es una respuesta. Ahora el módulo va después del archivo, y las rutas del vault se quedan en el
  nombre: 150 caracteres de carpeta por enlace se los estaba comiendo del presupuesto, y el modelo
  los pegaba enteros en medio de una frase.
- **De varias búsquedas, la primera se quedaba con el presupuesto.** El modelo buscó tres veces
  —«hessian unidades», después «unidades cálculo avanzado», y al final «programa calendario
  unidades», que era la que respondía— y las 16 fuentes de la primera llenaron el presupuesto. La
  ronda tardía es la informada: ahora, empatadas, gana la última.
- **«Escríbelo acá» se buscaba literal.** Un seguimiento sin palabras propias dejaba el tema en
  «pero escríbelo acá», y «pero» calza con cualquier documento del ramo: la búsqueda traía trece
  fuentes al azar y la respuesta salió sobre una guía de cónicas que nadie había mencionado. Ahora
  una pregunta sin tema propio hereda el de la pregunta anterior.
- **`LISTO` se estaba usando como «no se puede».** El modelo tenía la programación listada en el
  catálogo, sin leer, y se declaró listo para contestar «eso no está en tu material». Esa frase
  ahora tiene condición —solo si ningún pasaje habla del tema— y el paso que decide tiene prohibido
  rendirse: si no alcanza, busca.
- **Pedir un archivo sin tema devuelve sus primeros 1.200 caracteres.** Es como funciona
  `canvas_study_sources`: sin términos no hay ventanas que elegir, así que devuelve el principio.
  En un calendario de semestre eso son las semanas 01 a 03, y el ayudante contestó qué venía
  después de los límites cuando le preguntaron por el Hessiano. El cupo pide el documento **con**
  el tema, y si el tema no aparece ahí, recién entonces sin él.
- **Y una del despliegue, no del código**: `docker-compose.yml` fijaba `PLATAFORMA_TOOLS=0` de
  cuando esa variable *prendía* un canal experimental. Con la semántica nueva, 0 lo apaga: el
  despliegue habría dejado el código nuevo corriendo con el comportamiento viejo, sin que nada lo
  dijera.

Y una tercera vuelta, la de las preguntas sobre el calendario del ramo:

- **Al modelo no se le decía en qué fecha estamos, ni cuándo se actualizó cada documento.** Sin
  eso, «qué entra después del Hessiano» no tiene respuesta posible: depende de en qué semana estás.
  Ahora cada bloque del material va rotulado con su fecha y el prompt dice el día de hoy.
- **Dos documentos que se contradicen ya no compiten de igual a igual.** El ramo tiene la
  programación de agosto y una re-programación de noviembre, el mismo calendario con otras fechas, y
  el ayudante llegó a responder la semana 01 dos veces, una por documento. Comparar fechas es
  mecánico, así que lo hace el código: la versión vieja queda al final de la cola y su rótulo dice
  que la reemplazaron. Si no hay fecha en los dos, no se supone nada.
- **La frase de rendirse aparecía al final de respuestas que sí habían respondido.** «Eso no está en
  tu material» está definida como *primera* frase de una respuesta que no pudo contestar nada;
  pegada al final de tres párrafos, contradice lo que el modelo acababa de escribir. Se quita si hay
  contenido antes, y se conserva si la respuesta entera es esa frase.
- **La reescritura contaba el encargo.** Cerraba con «lo que falta por responder es la mención
  de…», que es el acta de la revisión y no la respuesta. El prompt lo prohíbe y el código lo quita
  del final, igual que ya se hacía con la línea de «Fuentes:» en las guías.

Los números del bucle —4 vueltas, 10 búsquedas, 8 revisiones, 11.000 caracteres de material, el
plazo— son criterio, no medición, y está dicho así en el código. El criterio es uno y es explícito:
**no importa la rapidez, importa la calidad del contenido**, así que son generosos. La excepción es
el presupuesto de caracteres, que no sube: ahí manda un hallazgo medido —un modelo chico pierde
atención en contextos largos—, y lo que mejora la respuesta no es más material sino material mejor
elegido, que es a lo que se dedica el resto del archivo.

### Y una medición, porque una corrida no dice nada

El modelo tiene temperatura y la cadena tiene seis pasos: mirar una respuesta y declarar que está
arreglado es engañarse. La misma pregunta, tres veces, con una rúbrica de cinco criterios:

> «que entra despues de hessiano calculo» — 3/3 nombra las integrales dobles · 3/3 ubica la semana
> 15 o posterior · 3/3 cita la re-programación · 3/3 no se contradice · 3/3 no transcribe la hoja de
> ejercicios. Entre 8 y 16 segundos por respuesta.

Antes de ordenar el material en tramos explícitos, esa misma pregunta daba tres formas distintas en
tres corridas: una correcta, una que se contradecía a sí misma («después del Hessiano vienen las
siguientes semanas: no hay información sobre el Hessiano») y una que transcribía una hoja de
ejercicios de Lagrange. La causa era el orden: un documento del que la revisión había sacado frases
le ganaba al calendario del ramo, porque hablar del tema y responder la pregunta no son lo mismo.

También se midió **subir de modelo**, que era la sospecha obvia: `gemma4:12b`, que el banco declara
el más capaz en abstracto, tardó **142 segundos** en esa pregunta y respondió **menos** que el 4B
con andamio — se derrama a la CPU en una tarjeta de 8 GB. La conclusión del banco sigue en pie: en
esta máquina el camino no es un modelo más grande, es un modelo chico mejor acompañado.

## Guías de estudio

Eliges un ramo y un tema, y sale un PDF armado solo con tu material. El reparto, paso a paso:

1. **El código busca.** `canvas_study_sources` dos veces: una reservada a anuncios y tareas, otra
   general. El cupo aparte no es capricho — el anuncio que dice «la prueba 2 entra hasta la unidad
   IV» pierde siempre contra un PDF largo si compiten por relevancia, y es justo el que responde
   lo que más se pregunta.
2. **El código arma el esqueleto.** Anuncios y tareas juntos en la primera sección, los módulos en
   la suya, el resto una sección por fuente fusionando las cortas. Las fuentes sin texto extraído
   se descartan antes de todo.
3. **El modelo redacta una sección por llamada**, con el material de esa sección y nada más.
   Devuelve prosa: no elige fuentes, no escribe las citas y no decide la estructura.
4. **El código valida y escribe.** Las citas de cada sección son las que el código le pasó, así
   que la validación de `canvas_write_study_guide` no puede fallar por una cita inventada. Si el
   modelo igual cuela un `(archivo:999)` que no existe, se borra antes de imprimir.
5. **Se compila a PDF** con `pdflatex` en una carpeta temporal. El `.aux` y el `.log` nunca entran
   al vault; el `.pdf` y el `.tex` quedan al lado de la nota, que es lo que permite abrirlos desde
   Obsidian y recompilarlos a mano.

Lo que no se puede hacer, se dice:

- **Sin modelo**, la guía se arma igual marcando «solo extractos literales»: el material tal cual,
  rotulado, sin redactar. El pie del PDF declara que no se usó modelo. Y si el modelo se cae a
  mitad, lo que ya se redactó se conserva: el resto sale como extracto, con un aviso, sin que la
  guía espere un timeout por cada sección que falta.
- **Sin LaTeX**, quedan el `.md` y el `.tex` y la pantalla explica por qué no hay PDF.
- **Si el ramo no tiene material con texto**, no se escribe nada: falla diciendo qué falta. Más
  vale eso que un PDF bonito que no dice nada.
- Lo que quedó fuera se cuenta por motivo, en pantalla y en el pie del PDF.

### Qué modelo y por qué

No se eligió de oído: se midió. `scripts/banco-de-modelos.mjs` (`npm run banco`) corre ocho
modelos sobre **once secciones armadas con material real del vault**, de tres ramos distintos, con
`SISTEMA_GUIA` importado del código para que el banco no mida un prompt que ya cambió.

Mide esta tarea y no las de los benchmarks públicos, porque no se parecen: aquí se le pide
**redactar en español de Chile a partir de pasajes dados, sin inventar y obedeciendo instrucciones
negativas** (no escribas el encabezado, no pongas una línea de «Fuentes:», no uses markdown). Un
modelo que programa bien puede ser malísimo en eso.

Las ponderaciones están escritas y razonadas en el archivo: **fidelidad 50, utilidad 30,
formato 15, velocidad 5.** Un modelo rápido que invente una fecha tiene que perder contra uno lento
que no, porque una guía que dice «la prueba es el 28» cuando el anuncio dice 27 hace llegar tarde a
alguien. El formato pesa poco porque el código lo limpia; la velocidad, porque entre 3 y 5 segundos
nadie nota la diferencia.

| Modelo | Peso | Nota | Fiel | Cifras | s/sección | tok/s | En VRAM |
|---|---|---|---|---|---|---|---|
| **`gemma4:e4b`** | 6,1 GiB | ~98 | 100% | **99%** | **1,1** | **149** | 100% |
| `gemma4:12b` | 7,5 GiB | 98,4 | 100% | 95% | 7,1 | 19 | 100% |
| `qwen3.5:9b-q4_K_M` | 6,1 GiB | 98,1 | 100% | 94% | 8,0 | 30 | 84% |
| `qwen3:8b` | 4,9 GiB | 96,1 | 100% | 90% | 8,5 | 25 | 80% |
| `qwen3.5:4b-q4_K_M` | 3,1 GiB | 95,6 | 89% | 96% | 2,1 | 92 | 100% |
| `gemma4:e2b-it-qat` | 4,0 GiB | 95,0 | 89% | 96% | 0,9 | 155 | 100% |
| `granite4:latest` | 2,0 GiB | 91,1 | 89% | 94% | 3,0 | 126 | 100% |
| `llama3.1:latest` | 4,6 GiB | 90,2 | **78%** | 91% | 6,9 | 35 | 87% |

«Fiel» es la proporción de secciones donde no inventó ninguna cifra, ningún mes y ninguna cita.
«Cifras» es cuántas fechas, horas y salas del material sobreviven textuales en la prosa.

**Cuánto confiar en la nota.** Repetida sobre el mismo modelo varía ±1 a 2 puntos, así que una
diferencia menor que eso no significa nada: `gemma4:e4b` midió 97,2 y 99,1 en dos corridas
limpias, y los tres primeros de la tabla están empatados. Lo que **sí** es reproducible corrida a
corrida es la velocidad, la residencia en VRAM y las dos columnas de fidelidad, y ahí las
diferencias son grandes.

> **El banco tuvo un defecto que falseaba sus propios números, y conviene que quede escrito.**
> Mandaba `keep_alive: "15m"` copiando a la plataforma, así que al pasar al modelo siguiente el
> anterior seguía residente y el nuevo entraba en la VRAM que sobraba. El síntoma que lo delató
> fue `gemma4:e4b` midiendo 35 s por sección y 5 tok/s cuando es capaz de 1,1 y 149: había quedado
> `gemma4:12b` ocupando la tarjeta, con 221 MiB libres. Eso explicaba también por qué la misma
> nota se movía hasta ocho puntos según el **orden** en que se corrieran los modelos. Ahora el
> banco descarga todo antes de cada candidato, y todas las cifras de la tabla son de tarjeta
> limpia. La lección es incómoda y vale igual: un banco de pruebas también hay que depurarlo.

Lo que se aprende de la tabla no es qué modelo gana, es **dónde está el filo**. Son dos filos
distintos y no coinciden:

- **La fidelidad se compra con tamaño.** Los cuatro de 4,9 GiB o más no inventaron nada en ninguna
  sección; los tres chicos inventan algo en 1 de cada 9; y `llama3.1` inventa en 2 de cada 9.
- **La velocidad se pierde al salir de la VRAM.** `qwen3:8b`, `qwen3.5:9b` y `llama3.1` no caben
  del todo —80 a 87%— y por eso tardan 7 a 8,5 s por sección. `gemma4:12b` sí cabe entero pero
  llena la tarjeta sin dejar aire y baja a 19 tok/s.

Puesto así, la elección se decide sola: **entre los que no inventan nada, `gemma4:e4b` es seis
veces más rápido que el siguiente**, y además es el que mejor conserva los datos duros (99% contra
95% y 94%). En la sección del calendario de evaluaciones deja las 15 fechas, horas y salas
textuales, mientras `qwen3.5:4b` llegaba a escribir «sala tres cero uno» en vez de «sala 301». Una
guía de estudio sirve justamente por esos datos.

`gemma4:12b` le gana en la nota compuesta por tres décimas, que es menos que el ruido de la propia
medición, y cuesta 7,1 s por sección en vez de 1,1. No compensa.

Y el peor de los ocho es `llama3.1:latest`, que era **el que corría antes de medir nada**: inventó
datos en 2 de 11 secciones.

#### Tres defectos que encontró el banco y que no eran del modelo

Vale la pena anotarlos porque ninguno se habría visto mirando una guía por encima:

1. **La ficha índice del ramo se convertía en sección.** Su texto son enlaces de Obsidian, no
   materia, así que el modelo devolvía o una lista de rutas de archivo copiadas o un párrafo
   explicando que no encontró nada. El código ya lo sabía a medias —`generarGuia` falla con 404 si
   esa ficha es la única fuente con texto—; ahora se excluye siempre.
2. **El encabezado repetido se imprimía debajo del `\section`.** El prompt lo prohíbe y los
   modelos lo escriben igual. `limpiarProsa` ahora lo quita, reconociéndolo con tildes, mayúsculas
   o dos puntos de más.
3. **Un hueco en el propio banco.** Su primera versión le dio 100% de formato a `gemma4:e4b`
   mientras repetía el encabezado en 3 de 10 secciones: la comprobación estaba en el diseño de la
   métrica y no en el código. Con ella puesta, el modelo baja de 99,6 a 98,7, que es el número
   honesto.

#### Dos cosas que conviene saber si se cambia el modelo

- **`num_ctx` se manda explícito, y eso arregló un error que estaba vivo.** No se mandaba nunca,
  así que el modelo corría con la ventana de su modelfile (4096 tokens por defecto). Lo que sobra
  no da error: Ollama lo corta **por adelante**, y por adelante van los anuncios, que el código
  pone primero a propósito. O sea que el recorte se comía justo el material que el orden estaba
  cuidando. Con el material, el historial y la respuesta, ya se pasaba con `llama3.1`.
- **El `razona` del perfil hay que medirlo, no suponerlo**, y rompe en las dos direcciones. A los
  que razonan hay que mandarles `think: false`: sin eso se gastan el presupuesto de tokens pensando
  y devuelven contenido **vacío**, así que cada sección caería a extracto literal sin explicación.
  A los que no razonan no se les puede mandar el campo: Ollama responde 400 con `"llama3.1:latest"
  does not support thinking`. Los dos casos están comprobados contra el Ollama de esta máquina.
  Aparte, el texto pasa por un filtro antes del PDF, y eso no es paranoia: el pensamiento del
  modelo suele repetir las claves de cita que acaba de leer, y esas claves **sí** están permitidas,
  así que el filtro de citas inventadas no las borraría.

> **Inkling 2 Mini**, de Thinking Machines, era el objetivo. No corre en esta máquina y hay dos
> razones independientes: Ollama lo soporta solo en Apple silicon (v0.40.17: *«PC support will
> follow in an upcoming release»*), y el tag oficial pesa 20 GB contra 8 de VRAM y 16 de RAM. Hay
> GGUF de terceros de 13,4 GB que sí cabrían por llama.cpp, pero con los expertos corriendo en
> RAM DDR4 una guía serían minutos por sección. Cuando Ollama saque el soporte para PC, el perfil
> es una entrada más en el registro.

## Qué hay hasta ahora

| | Estado |
|---|---|
| Puente en proceso con el MCP | listo |
| Acceso con correo, contrasena y roles | listo |
| Vault y cookie por usuario | listo |
| Crear, registrar y quitar usuarios | listo |
| Pantalla de material | listo |
| Archivos del ramo y grafo del vault | listo |
| Chat sobre tu propio material | listo |
| Ayudante que decide que leer y vuelve a buscar | listo |
| Guías en LaTeX → PDF | listo |
| Ambiente en contenedor | listo |
| Modelo en contenedor, con la GPU pasada | listo |
| Postgres y el servicio de datos | listo |
| Menú de 7 secciones reducido a 3 | listo |
| El cuadro de adopción agregado en SQL | listo, con paridad comprobada |
| Usuarios y sesiones en Postgres | listo |
| El índice de búsqueda en Postgres | listo, con las diferencias medidas |
| Cuentas de la biblioteca en Postgres | listo |
| `archivo.sqlite` retirada, sin pasar a Postgres | listo, con el porqué escrito |
| Encuesta y cuadro de adopción | listo |
| Tareas pendientes y entrega en dos pasos | listo |
| Extracción de texto de los adjuntos | listo |
| Indexación distribuida, Parquet, registro verificable | fase 3 |

La pantalla de material se lee del disco, así que **sigue sirviendo aunque la sesión de Canvas
haya vencido**: muestra lo sincronizado y un aviso explicando qué es lo que no se pudo
actualizar, en vez de una pantalla en blanco.

### Extracción de texto

Hasta hace poco **ningún adjunto aportaba texto**: los PDF y las presentaciones estaban en el
disco pero no se podían leer, y una guía de Grafos se armaba con 14 de 155 fuentes. Las otras 141
eran el límite más grande de la plataforma.

`scripts/extraer-texto.py` lo resuelve. Escribe exactamente lo que el MCP busca —
`<ramo>/Fuentes extraidas/<file_id>.txt`, que es el contrato que está en su `src/study.mjs` — para
cada archivo de `<ramo>/Descargas/`.

```bash
pip install PyMuPDF python-docx python-pptx
python scripts/extraer-texto.py --dry-run     # dice qué haría
python scripts/extraer-texto.py
```

Sobre este vault: **415 adjuntos extraídos, 0 fallos**, 9 sin capa de texto y 50 en formatos que no
son texto (17 vídeos, 19 planillas, 10 imágenes). Y el cambio que importa no es el número: una guía
sobre autómatas pasó de tener secciones tituladas «Vista general del ramo» y «CALENDARIO
EVALUACIONES» a tenerlas tituladas «Teoría de Autómatas. Libro» y «Apuntes Leng Gramáticas
Autómatas», con la definición de máquina de Moore y los ejercicios del capítulo adentro.

Es un paso **opcional y aparte** a propósito. La plataforma declara una sola dependencia de npm y
ningún paso de compilación, y esa promesa es media nota del ramo; extraer PDF, DOCX y PPTX necesita
librerías de Python que la romperían para todo el mundo aunque solo las use quien tenga adjuntos.
La plataforma levanta y arma guías sin esto: lo que cambia al correrlo es cuánto material tienen
esas guías.

**No inventa texto.** Un PDF escaneado no se puede leer sin OCR, y el script no hace OCR: lo deja
anotado y no escribe un `.txt` vacío que haría creer a la plataforma que esa fuente ya se extrajo.

#### Dos cosas que solo aparecieron al extraer

Las dos estaban latentes y ninguna se habría visto sin material de verdad:

- **El índice de un libro no es materia.** Mientras las fuentes eran notas cortas daba igual; con
  un libro de trescientas páginas, su primer pasaje es el índice, y como el tope por fuente recorta
  por el principio, la sección salía enumerando títulos en vez de explicarlos. El umbral para
  detectarlo se midió, no se eligió a ojo: ese índice tiene 30% de líneas con puntos conductores
  —por debajo de cualquier umbral razonable— pero 61% de líneas que son **solo un número**. Sumadas
  dan 90%, contra 5% y 0% de los dos pasajes de materia que venían detrás.
- **Un carácter de control tumbaba el PDF entero.** Están por debajo del tope seguro de
  `escaparLatex`, así que pasaban enteros; un `0x03` en medio de un ejercicio mataba la compilación
  con «Fatal error occurred, no output PDF file produced» y el log solo decía `^^C`. Se filtran en
  los dos sitios: en el extractor y en el generador de LaTeX, que es el último portón antes del PDF.

Por eso la extracción de texto es la primera pieza de la fase 3, y no un ítem del temario: es la
que convierte cientos de archivos descargados en material citable.

## Adopción

Una plataforma que nadie usa no se distingue de una que funciona, si lo único que se mira es que
las pruebas pasen. Las cuatro preguntas que hay que poder contestar son concretas, y el panel
**Adopción** las contesta con datos:

| | Cómo se mide |
|---|---|
| **¿La terminó?** | Hizo los tres pasos del recorrido: pegar la cookie, sincronizar un ramo y generar una guía. El cuadro muestra los tres por separado, así que de quien no llegó se sabe dónde se quedó. |
| **¿Cuánto la usa?** | Guías generadas, sincronizaciones y mensajes de chat. |
| **¿Sigue entrando?** | Días distintos con actividad, cuándo fue la última vez y si estuvo activo en los últimos siete días. «Vuelve» exige **dos días distintos**: entrar diez veces en una tarde y no aparecer nunca más no es retención, es una prueba. |
| **¿Respondió la encuesta?** | Cinco preguntas, una sola obligatoria. Se puede responder de nuevo; se guarda la última y se conserva la fecha de la primera. |

Dos decisiones que vale declarar:

**La guía se cuenta cuando existe, no cuando se pide.** `POST /api/guia` solo encola un trabajo en
segundo plano. Si el evento se registrara ahí, el informe contaría intentos y «terminó» se pondría
en verdadero para alguien que lanzó una guía que falló. El registro va dentro del trabajo y después
del `await`.

**Medir no puede romper la plataforma.** `registrar()` nunca lanza: si el disco está lleno se
pierde el evento y la petición sigue su curso. Es preferible un hueco en la medición a una guía que
no se generó por culpa de una estadística.

### Lo que no se guarda

Esto son datos personales de compañeros de curso: quién entró, cuándo y cuántas veces. Por eso:

- La carpeta `metricas/` está en `.gitignore` y se monta como volumen, igual que `secretos/` y
  `vaults/`. No se versiona y no sale de esta máquina.
- Lo mismo vale para la base: los datos viven en el volumen `datos-postgres`, que no es parte del
  repositorio, y el puerto de Postgres no se publica ni a `127.0.0.1`. La clave está en
  `secretos/postgres.pass`, que `.gitignore` ya cubre.
- **No se registra contenido.** Ni el tema de una guía, ni lo que se pregunta en el chat, ni qué
  ramo se sincronizó. Solo que la acción ocurrió.
- Los intentos de acceso fallidos no se registran: convertiría el archivo en un rastro de quién se
  equivoca de contraseña.
- El cuadro es **solo para administradores** (`GET /api/metricas` responde 403 a un estudiante).
  Cada quien ve su propia encuesta en `GET /api/encuesta` y nada más.
- El resumen arma cada fila nombrando los campos uno por uno, así que el hash de la contraseña no
  puede colarse. Hay una prueba que lo verifica.

El registro es `metricas/eventos.jsonl`, una línea por evento, que se agrega y no se reescribe: si
el proceso muere a mitad de una escritura se pierde a lo sumo la última línea y las anteriores
siguen siendo legibles.

### El cuadro se agrega en SQL, pero el registro no se movió

`resumen()` leía el JSONL **completo y lo reagregaba en cada petición**. Con 24 eventos da igual;
el punto es que el costo crecía con el registro. Ahora eso se hace en Postgres con un `GROUP BY`
sobre índices.

**Lo que no se tocó es quién escribe.** `registrar()` sigue siendo síncrona, sigue sin poder
lanzar, y sigue escribiendo el JSONL antes que nada. Pasarla a Postgres por HTTP la habría vuelto
asíncrona y le habría dado una forma nueva de fallar, justo a la función cuyo comentario dice que
perder una medición no justifica tumbar la petición de alguien que está tratando de estudiar.

Así que el JSONL quedó como **registro de escritura adelantada** —append-only, lo primero que toca
el disco— y un cargador en el servicio `datos` lo lleva a la base desde una marca de agua en bytes.
Por byte y no por contenido: dos eventos idénticos en el mismo milisegundo son posibles, y
deduplicar por valor perdería uno de los dos sin que nadie lo note. **Si Postgres se cae, la
medición se sigue registrando igual** y el cuadro se cae al cálculo en memoria, que no se borró.

De paso es la arquitectura que pide el programa del ramo —log inmutable más capa de servicio, lo de
Marz y Warren de la bibliografía básica—. No se eligió por eso, pero coincide.

#### La paridad, que es lo que autorizó el corte

```bash
docker compose exec web node scripts/paridad-metricas.mjs    # npm run paridad
```

Compara las dos salidas **campo por campo**, sin tolerancia, en dos pasadas:

1. **Los datos reales**: 24 eventos, 2 usuarios.
2. **Una carga sintética** de 13 eventos y 4 usuarios, construida para los casos que los datos
   reales no ejercitan: un usuario **sin ningún evento** —el que hay que mirar en el informe y el
   que desaparece si se recorren solo los eventos—, varios días distintos, un usuario que no está
   en la lista, encuestas con y sin la nota `sirvio`, y **dos eventos a los lados de la medianoche
   UTC**. Ese último es el que importa: son dos días en UTC y uno solo en Santiago, así que si el
   SQL usara la zona del contenedor, `dias_activos` y `vuelve` saldrían distintos.

Los datos sintéticos **no tocan la medición real**: el lado SQL los agrega en tablas `TEMPORARY`
dentro de una transacción que siempre se revierte.

Las dos pasadas dan idéntico.

#### Un defecto que se replicó a propósito

Los días se cuentan **en UTC**, no en Santiago, porque `dia()` corta la cadena ISO que escribió
`toISOString()`. Quien estudia a las 21:30 de un lunes aparece como martes. Es discutible, pero
arreglarlo dentro de la migración habría hecho que la comparación de paridad dejara de significar
nada: no se puede verificar que dos cosas son iguales mientras se cambia una. Queda anotado como
cambio aparte.

## Lo que encontró la revisión, y cómo se comprobó

Se auditó el repo con una pauta de revisión por prioridad —correcto, seguro, aguanta carga, probado,
rápido, sin sobras— y salieron nueve cosas. Las nueve están aplicadas. Dos valen contarse porque
eran **defectos silenciosos**: producían datos o enlaces equivocados sin que nada fallara a la vista.

**Los eventos se podían cargar dos veces.** `SELECT … FOR UPDATE` bloquea filas, y la primera vez la
fila de la marca de agua **no existe**: no bloquea nada. Como `cargar()` tiene dos llamadores —el
hilo de fondo y el resumen, que carga antes de responder—, en el primer arranque los dos leían
`desde = 0` y metían las mismas líneas. No hay clave única que lo impidiera: se quitó a propósito,
porque dos eventos idénticos en el mismo milisegundo son posibles.

Se comprobó en las dos direcciones, no de palabra. Dos cargas simultáneas con el arreglo puesto:
**28 líneas, 28 filas**. Quitando el arreglo: **28 líneas, 56 filas**. El panel de adopción habría
dicho el doble del uso real.

**La etiqueta «semestre actual» mentía.** Salía cuando `carpeta.split("/").length > 2`, o sea
«está dentro de una carpeta de semestre» —cualquiera—, así que los ramos de 2023, 2024 y 2025
también decían «actual» y la etiqueta no distinguía nada. Ahora la tarjeta muestra el semestre de
verdad, y «el actual» se decide con los datos: es el más nuevo que hay en el vault. Derivarlo del
reloj obligaría a codificar cuándo parte cada semestre en la UTEM, que cambia, y a equivocarse en
silencio todos los años. Medido: 6 ramos en «Segundo semestre 2026» marcados, los otros tres no.

Las demás: la doble escritura ahora dice cuándo quedó partida en vez de soltar un `EACCES` pelado;
las sesiones se escriben en una cola encadenada, porque dos ingresos casi a la vez podían pisarse al
mandar el conjunto completo sin esperarse; `GET /plataforma/sesiones` dejó de borrar las vencidas
—un GET no debería escribir— y eso lo hace el hilo que ya pasa cada 30 s; nginx dejó de reenviar la
`CF-Connecting-IP` que manda el cliente, que hacía el límite de intentos esquivable pegándole
directo al puerto; y `.boton-contorno` se fundió con `.boton.suave`, que eran el mismo estilo con
dos nombres.

## Los «tells» de interfaz generada, revisados uno por uno

Se pasó la pantalla por un catálogo de las marcas que delatan una interfaz hecha por plantilla o por
un modelo. Lo que salió **limpio**, comprobado y no supuesto:

| | |
|---|---|
| Degradados, púrpura `#8B5CF6`, azul-a-violeta | **cero** |
| Animaciones, `fade-up` en todo | **cero**: la hoja no tiene una sola `@keyframes` |
| Rayas largas en prosa | **cero**: las dos que hay son el guion de «sin valor» en una celda |
| Texto gris de bajo contraste | **no**: el peor par es 6,32:1, y los seis medidos pasan AA |
| Anchos rígidos que desbordan | **ninguno** fuera de media queries. El único `min-width: 520px` es la tabla, y está dentro de su propio `overflow-x: auto`, que es el patrón correcto |
| Foco invisible en los botones | **no**: lo da la regla genérica `button:focus-visible` |
| Enlaces escondidos en móvil sin menú | **no**: a ≤820 px la lateral pasa a una banda arriba y el menú se vuelve horizontal; plegada deja el botón para abrirla |

**Dos cosas estaban mal y se arreglaron:**

**Ningún botón se veía pulsado.** No había un solo `:active` en toda la hoja: cada control tenía su
`:hover` y ninguno confirmaba la pulsación. En una pantalla donde sincronizar tarda medio minuto,
ese hueco se siente como que no registró el clic y se vuelve a pulsar. Ahora hay un nudo de 1 px,
**definido una vez** para los nueve controles que se pulsan, y con su variante para quien pidió menos
movimiento —a ese se le cambia el brillo en vez de moverlo, porque igual necesita saber que pulsó—.
Un nudo y no una escala: agrandar al pulsar es el reflejo de plantilla y además mueve lo de al lado.

**Había tres palomitas muertas.** El HTML traía `<span class="marca">✓</span>` en cada ventaja de la
portada y el CSS las escondía con `display: none`. La lista ya usa números con filete, que es lo
correcto; lo que sobraba era el span y la regla que lo tapaba. Seis líneas menos.

**Una queda, y es decisión tuya, no defecto:** sobre el título de la portada hay un rótulo en
versalitas espaciadas con el nombre de la universidad. El catálogo dice que eso es un *kicker* y que
el titular debe encabezar. Acá es atribución institucional, y `.impeccable.md` declara que «la
identidad de la UTEM manda sobre el gusto». Lo dejo puesto; quitarlo es una línea.

## Pruebas

```bash
npm test
```

201 pruebas con el runner de Node, sin red, sin Ollama y sin tocar el vault. Lo que cubren es lo
que rompe un PDF en silencio: el escapado de LaTeX (una sola pasada, y ningún codepoint raro
sobrevive), que toda sección salga con al menos una cita y que todas vengan del material, que una
cita inventada se descarte, y que `canvas_submit_assignment` siga prohibida. La única que necesita
LaTeX instalado se salta sola si no está.

Las del bucle del ayudante corren contra un vault de mentira en memoria, con un anuncio, la
programación de un ramo y un libro que no responde ninguna de las dos cosas. Cubren los límites,
que son lo que importa cuando el modelo decide: que el `course_id` lo ponga el código aunque el
modelo pida otro, que el presupuesto de caracteres no lo elija él, que una búsqueda sin tema no se
ejecute —llamar así traería el ramo completo—, que la misma búsqueda no se haga dos veces, que el
techo de búsquedas se respete, que una búsqueda caída no bote la respuesta, y que un `tool_call`
escrito como texto suelto se rescate igual.

Las del modelo corren contra un Ollama de mentira —un servidor `node:http` en un puerto al azar,
no un `fetch` parcheado— así que se ejercita el `fetch` de verdad y los códigos de estado de
verdad sin que haya ningún modelo bajado. Cubren que la petición lleve `num_ctx` (ver abajo), que
el razonamiento del modelo no llegue nunca al PDF, que un modelo caído se intente una vez y no
una por sección, y que tener `qwen3.5:4b-q4_K_M` bajado con `qwen3.5:4b` configurado cuente como
disponible.

Las quince de adopción cubren lo que haría quedar mal al informe: que medir tumbe una
petición, que quien se registró y nunca volvió desaparezca del cuadro —justo el que hay que
mirar—, que «terminó» se ponga en verdadero sin haber generado una guía, y que el resumen
arrastre el hash de una contraseña.

Y corren **fuera de esta máquina** en cada push: `.github/workflows/test.yml` las pasa en Node 18
y en Node 24, los dos extremos del rango que declara `engines`. Es la parte verificable de
«ambiente reproducible»: si clonar el repositorio y correrlo solo funciona en el portátil donde se
escribió, no era reproducible. Ahí no hay LaTeX a propósito, así que la prueba que compila de
verdad se salta sola —eso ya lo cubre la imagen de Docker.

## Diseño visual

### La plataforma y la biblioteca se ven igual

Eran el mismo proyecto y se abrían como dos aplicaciones distintas: una en azul UTEM con esquinas a
escuadra y una lateral navy, la otra en petróleo con tarjetas redondeadas y cabecera horizontal.
Ahora la plataforma usa la paleta y las formas de la biblioteca, con los valores copiados tal cual
de `web/public/biblioteca/biblioteca.css`:

| | Valor |
|---|---|
| Papel | `#f7f6f2` |
| Tinta | `#172530` |
| Acento | petróleo `#103743` — el azul `#004E9A` se queda solo en el escudo |
| Acción principal | verde lima `#c5e792` con texto `#182b23` |
| Línea | `#d6d3cb` · borde de ficha `#cad9dc` |
| Fichas | blancas, radio `.65rem` · controles `.4rem` |

**La lateral pasó por tres formas y se quedó plegable.** Primero fue una columna navy de 268 px con
un índice numerado, que tenía sentido con nueve secciones: era la página de contenidos de un
impreso. Con tres dejó de tenerlo, así que se probó una cabecera horizontal como la de la
biblioteca. Y terminó en lateral otra vez, pero **plegable**, porque eso resuelve el conflicto de
verdad: la navegación se quiere al costado, y el chat y el material se quieren anchos.

Plegada deja solo una tira con el botón, sin iconos. No es un olvido: este proyecto no tiene
iconos, y media palabra cortada se lee peor que nada. El estado se recuerda, porque quien la pliega
es porque quiere el ancho y reabrirla en cada carga sería deshacerle la decisión.

El activo se marca con un filete verde lima a la izquierda, no con un bloque de color: sobre la
tinta de la lateral, un fondo verde lleno grita más que el contenido.

**El modo oscuro se quedó**, aunque la biblioteca no lo tenga. Se derivó bajando el petróleo hasta
fondo en vez de inventar otra paleta, y el verde lima no se toca: es el único color saturado y
funciona igual sobre los dos fondos, así que la acción principal se ve igual de día y de noche.

**Lo que esto le cuesta al diseño anterior**, dicho y no disimulado: el «impreso» se acabó. Las
tarjetas transparentes separadas por filetes de 1 px eran una idea coherente y defendible. Entre esa
coherencia y la de que las dos pantallas del proyecto sean la misma aplicación, gana la segunda.

### El menú pasó de siete secciones a tres

Había nueve items —Material, Archivos, Grafo, Guías, Chat, Tareas, Biblioteca, Cookie, Encuesta— y
cada uno con su pantalla. La medición decía otra cosa: de 27 eventos registrados, **10 son
`chat.mensaje`** y 4 sincronizaciones. El resto del menú casi no se tocaba.

| Qué pasó | Por qué |
|---|---|
| **Archivos** se fundió en Material | Eran la misma pregunta partida en dos: «qué ramos tengo» y «qué tengo de este ramo». Ahora se pulsa la tarjeta del ramo y **se entra**, como en la biblioteca pública. |
| **Guías** y **Chat** se fundieron en «Estudiar» | Las dos le preguntan al mismo material y las dos empiezan igual: un ramo y un tema. Separarlas obligaba a elegir la herramienta antes de saber qué se quería. |
| **Tareas** pasó a ser un aviso arriba de Material | Es algo que avisa, no un sitio al que ir. Un item de menú ocupa lo mismo con cero tareas que con siete; un aviso desaparece. |
| **Grafo** se eliminó | 520 líneas de `app.js` para dibujar algo que se veía bien y no contestaba ninguna pregunta. |
| **Encuesta** se eliminó | Una respuesta en todo el semestre. |

Quitar la encuesta dejaba muerta la cuarta pregunta del cuadro de adopción, así que esa tarjeta
ahora muestra **guías generadas**, que mide lo mismo que la encuesta pretendía medir —si esto sirvió
para estudiar— con un dato que la plataforma ya tiene.

**Lo que NO se borró:** la pantalla de entrega en Canvas. Tiene catorce pruebas y cuatro capas que
impiden entregar sin confirmar; eso no se tira para acortar un menú. Salió del menú y se abre desde
el aviso de tareas.

#### Entrar a un ramo reemplaza la vista, no la alarga

La primera versión de esto mostraba los archivos **debajo** de la grilla de cursos. Funcionaba y
estaba mal: dejaba nueve tarjetas encima de lo que se venía a ver, y había que recorrer con el
scroll justo lo que ya se había decidido no mirar.

Se copió el patrón que la biblioteca pública ya usaba, porque ahí el problema estaba resuelto:
`biblioteca.js:256` tiene **una sola lista que se reemplaza**, el título pasa a ser el nombre del
ramo, y aparece un «Volver a los ramos». Acá quedó igual: entrar esconde la lista de cursos entera
—la sincronización, la ruta del vault, el aviso de tareas— y deja el título del ramo, una línea con
sus cifras (`30 notas · 25 descargados · 25 sin texto`) y el material.

Dos detalles que salieron de copiarlo bien y no a medias:

- **El «volver» va arriba del título, no abajo de la lista.** Es lo primero que se busca cuando se
  entró al ramo equivocado, y abajo de doscientos archivos no está.
- **Cambiar de sección vuelve a la lista.** Ir a Estudiar y regresar a Material no debería dejar
  abierto el ramo de hace media hora.

Las cifras pasaron de cuatro números grandes en fila a una línea de texto: ahí son contexto del
título, y en tamaño grande competían con el nombre del ramo.

### El chat y las guías comparten una barra abajo

La conversación estaba en medio de la página y el campo de escribir en una tarjeta **debajo**. Con
dos preguntas ya había que recorrer la página entera para volver a escribir, y la respuesta nueva
aparecía fuera de la vista. O sea que la interacción más repetida de la plataforma era la peor
resuelta.

Ahora el panel ocupa el alto disponible y se parte en tres: cabecera, lienzo que scrollea solo, y un
*composer* fijo abajo. Una cápsula con `+` a la izquierda, el campo al medio y el botón de enviar a
la derecha. **Enter** envía, **Shift+Enter** salta de línea.

El `+` abre un menú con el ramo y, en modo guía, lo que antes eran ocho campos sueltos en un
formulario: título, fecha, hora, sala y «solo extractos literales». Están ahí porque se tocan una vez
y después estorban. El ramo activo se ve **siempre** en un chip sobre la barra, sin abrir nada: es el
dato que cambia la respuesta entera y esconderlo dejaría a alguien preguntándole al ramo equivocado
sin saberlo.

**El modelo no se elige.** Cuál corre lo decide `PLATAFORMA_MODELO` en el servidor, así que un
desplegable prometería algo que la pantalla no puede cumplir: se informa en una insignia y se acabó.

Dos cosas que la cápsula redondeada rompe del resto del diseño, a propósito: es el único sitio donde
se escribe en prosa, y el radio grande dice «escribe aquí» sin un rótulo. Si se repitiera en las
tarjetas dejaría de significar nada.

**La pantalla se parece a lo que la plataforma fabrica.** Lo que sale de aquí son guías
tipografiadas en LaTeX y un vault de Obsidian: documentos. Durante un tiempo la pantalla fue otra
cosa —un panel de control con lienzo gris, cards blancas con sombra, cabecera en degradado y seis
variantes distintas de píldora de 999 px—, que es exactamente lo primero que sale cuando una
aplicación tiene nueve secciones y tablas. Se notaba que era lo primero que salió.

Ahora es un impreso: filetes de 1 px en vez de cajas, un **índice numerado** en lugar de una barra
de pestañas, y el blanco puesto donde separa. La estructura —lateral, barra superior, paneles— se
queda como estaba, porque para nueve secciones funciona; lo que cambió es el tratamiento.

**Tres valores y se acabó: papel, tinta y un acento.** La tinta es el `#021C36` de la UTEM y el
acento su azul `#004E9A`. No hay verde de «bien» ni rojo de «mal»: el estado se dice con la palabra
escrita, con versalitas y con un punto lleno o hueco. Lo único que grita es el error, y grita
invirtiéndose a tinta plena, que destaca más que cualquier rojo y no gasta un color de la paleta.
El verde `#7AB82F` de la marca quedó fuera: con tres valores en total no caben dos acentos.

> Los colores vienen de Brandfetch, no del manual oficial: el PDF del Manual de Identidad Visual
> 2025 que publica utem.cl responde 404 y la página de identidad no lista códigos. Si el manual
> dice otra cosa, se cambian los `--utem-*` en `estilo.css`.

**La tipografía del sistema, y esto es una corrección.** Durante un tiempo acá decía «Palatino para
la estructura, Cascadia o Consolas para el dato», y que no hubiera sans era deliberado: serif más
monoespaciada es la pareja de un documento técnico, que es lo que esto produce. El argumento se
sostenía en el papel. En pantalla no se leía.

El problema no era la Palatino. Era que la monoespaciada **no estaba en el dato**: estaba en los
rótulos, las pills, las celdas de tabla, los botones y los campos —cuarenta reglas—, casi todas a
11 o 13 px y en gris aguado. Una monoespaciada en texto de interfaz cuesta el doble de leer, y a
ese cuerpo y ese contraste no hay familia que lo arregle. Lo que se había escrito como «la
monoespaciada va donde significa algo» describía una intención, no el CSS.

Ahora hay una sola familia para la interfaz, la que ya tiene el sistema (`system-ui`, que en
Windows cae en Segoe UI), y la monoespaciada quedó en el único sitio donde de verdad significa
algo: la clase `.mono`, que son rutas, hashes e identificadores, donde importa que cada carácter
ocupe lo mismo y que el 0 no se confunda con la O. Sigue sin traerse nada por CDN.

**Lo que se perdió, dicho y no disimulado:** el carácter editorial de la pantalla. Esto se ve más
genérico que antes, y se eligió así. Una herramienta de estudio que cuesta leer no se compensa con
estilo.

El único sitio con más de tres tonos es el **grafo**, y es inevitable: seis tipos de nota necesitan
seis marcas distinguibles. Antes eran un arcoíris de seis colores sin relación entre sí; ahora
salen todos del mismo eje azul-tinta y se distinguen por claridad, salvo el anuncio —el tipo que
avisa— que lleva el único ocre.

Todo en CSS plano, sin Tailwind y sin paso de compilación: el proyecto no tiene más dependencia que
el MCP y no iba a sumar una para pintar botones. El modo oscuro va por `[data-theme]` y **ningún
texto baja de 4,5:1 de contraste en ninguno de los dos temas**, medido sobre la página.

## Estructura

```
web/src/servidor.mjs        http nativo de Node, sirve public/ y la API
web/src/auth.mjs            scrypt, sesiones de servidor y cookie HttpOnly
web/src/usuarios.mjs        usuarios, roles y un vault por cada uno
web/src/canvas.mjs          puente en proceso al MCP + lista de herramientas permitidas
web/src/cookie.mjs          guardar y probar la cookie de sesion, sin pasar por el modelo
web/src/sincronizacion.mjs  traer los ramos, uno por uno y con reintentos
web/src/trabajos.mjs        trabajos en segundo plano con avance consultable
web/src/vault.mjs           leer el vault: contenido del ramo, notas y grafo
web/src/agente.mjs          el modelo local; el bucle del ayudante y el recorte del material
web/src/guias.mjs           el pipeline de la guia: fuentes, secciones, citas
web/src/latex.mjs           escapado, plantilla y compilacion a PDF
web/src/metricas.mjs        adopcion: quien termino, cuanto usa, si vuelve, si respondio
web/src/entregas.mjs        entregar en Canvas, en dos pasos y acotado a tu carpeta
web/public/                 la pagina: HTML, CSS y JS a mano
scripts/extraer-texto.py    convierte los adjuntos en texto citable (opcional, Python)
scripts/banco-de-modelos.mjs  mide que modelo sirve para esta tarea (npm run banco)
test/                       node --test, sin red y sin vault
biblioteca/estado.py        la contabilidad del archivador, en memoria y un JSON (era archivo.sqlite)
biblioteca/migrar-archivo.py  repone esa contabilidad desde archivo.sqlite, una vez
datos/servidor.py           el unico servicio que habla SQL (Python, puerto 8093)
datos/migrar.py             aplica las migraciones y se niega si alguna fue editada
datos/esquema/              las migraciones, numeradas y append-only
datos/init/                 solo las extensiones: corre cuando el volumen nace vacio
Dockerfile                  Node fijado + la instalacion minima de LaTeX
docker-compose.yml          los nueve servicios: web, modelo, base, datos y biblioteca
.env.example                todas las variables, con lo que hace cada una
usuarios.example.json       plantilla de configuracion (usuarios.json no se versiona)
.github/workflows/         los tests en Node 18 y 24, en cada push
```

## Lo que no entra al repositorio

Cookies de Canvas, claves de sesión y tokens. Ni en el código, ni en la documentación, ni en los
comandos registrados. `usuarios.json` está en `.gitignore` porque guarda los hashes de las
contraseñas; las cookies de Canvas no están ahí ni en ninguna parte del repositorio.

## Licencia

MIT, en `LICENSE`. El material de clase que la plataforma ordena **no** lo cubre: eso es de quien
lo escribió, vive en el vault de cada persona y no se versiona.
