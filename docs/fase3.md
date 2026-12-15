# Fase 3 del proyecto semestral INFB6074

La plataforma de estudio sincroniza Canvas por usuario, busca en el vault y redacta guías con fuentes. La fase 3 agrega un proceso por lotes que relee los adjuntos, escribe Parquet y crea un índice derivado para estudiar el costo de búsqueda. La guía sigue pasando por LaTeX y pdflatex.

## Reproducir la medición

Desde la raíz, con Docker Compose, el servicio de datos operativo y un vault sincronizado:

```powershell
$consultas = @('automata finito', 'gramatica', 'expresion regular', 'lenguaje formal', 'grafos')
$ramoContenedor = '/vaults/usuario/Canvas/semestre/31151-nombre-del-ramo'
docker compose --profile estudio run --rm --build estudio-indice $ramoContenedor --ambito usuario --consulta $consultas[0] --consulta $consultas[1] --consulta $consultas[2] --consulta $consultas[3] --consulta $consultas[4]
$env:CANVAS_BASE_URL = 'https://utem.instructure.com'
$env:CANVAS_VAULT_DIR = $vault
npm ci
node scripts/medir-mcp-fase3.mjs 31151 @consultas
```

Usa la ruta del ramo dentro de `/vaults`, con su carpeta `Descargas`, y el identificador estable del vault como `--ambito`. Para medir el MCP desde el anfitrión, define `$vault` como la raíz de ese mismo vault. El lote deja Parquet en `salida/estudio` y registra sus pasajes en `estudio.pasajes` de PostgreSQL, con un índice GIN sobre `tsvector`. Cada consulta se acota al vault, ramo y corrida. El mes corresponde a la modificación del adjunto en UTC. El corpus, el Parquet y el registro de procedencia se mantienen en el entorno privado.

```sql
SELECT cita, archivo, lugar, corrida
FROM estudio.pasajes
CROSS JOIN to_tsquery('simple', 'automata | finito') AS consulta
WHERE ambito = 'usuario' AND curso = 31151 AND corrida = '<huella de la corrida>'
  AND vector @@ consulta
ORDER BY ts_rank_cd(vector, consulta) DESC, posicion
LIMIT 10;
```

La tabla del índice conserva el archivo, localizador, huella del original y corrida de extracción por pasaje. PDF y PPTX conservan páginas y láminas. DOCX y texto plano se identifican por documento. Si queda solo el texto extraído previamente, se marca que carece de numeración. La guía lee el registro de su propio ramo y conserva la cita de Canvas, la corrida y las ubicaciones disponibles. Cuando una fuente tiene varias ubicaciones, el PDF indica su número y el resultado del trabajo devuelve la lista. Una cita a un documento completo no permite afirmar qué página respalda cada frase de la guía.

## Corridas históricas de Grafos con SQLite FTS5

| Medida | Resultado |
| --- | ---: |
| Adjuntos descargados | 138 |
| Archivos citables antes y después | 120 / 120 |
| Cobertura | 86,96 % antes y después |
| Pasajes con página o lámina | 5.424 de 5.456 |
| Extracción, exportación e indexación | 11,412 s |
| Reconstrucción independiente | Mismo hash del contenido lógico |
| Consultas con resultados | 5 de 5 |
| p95 FTS5 | 1,905 ms |
| p95 barrido lineal en memoria | 9,776 ms |
| p95 MCP local | 485,025 ms |

Se usaron cinco consultas con diez repeticiones por vía. FTS5 entrega ubicaciones en adjuntos y el MCP arma fuentes para chat y guías, con otros tipos de notas. Los tiempos miden sus interfaces y no equivalencia de resultados. El índice queda bajo la meta de 300 ms. La cobertura conserva la línea base y queda por debajo de la meta del 90 %. El chat sigue sirviendo con el MCP. Queda por medir el uso del índice durante tráfico concurrente y la trazabilidad exacta a página por cada afirmación de una guía.

La configuración Docker descarga el MCP fijado por commit al clonar el repositorio. En desarrollo `PLATAFORMA_MCP_CONTEXT` puede apuntar a una copia local del conector.

## Repetición del 10 de diciembre de 2026

Se repitió el ensayo en Windows, con AMD Ryzen 7 5700X y 16 GiB de RAM nominales. Versiones observadas: Python 3.9.13, SQLite 3.37.2, PyArrow 21.0.0, PyMuPDF 1.26.5, Node.js 24.11.1 y Docker Compose 5.7.1. El lote y las consultas se ejecutaron en el anfitrión. Se conservó el orden de las consultas y no se controló la caché fría.

| Vía | Muestras | p95 |
| --- | ---: | ---: |
| FTS5 | 50 | 2,104 ms |
| Barrido en memoria | 50 | 8,640 ms |
| MCP local | 50 | 297,849 ms |

Se reprodujeron los conteos de adjuntos, citas y pasajes. El lote tardó 16,694 s y las dos construcciones coincidieron en el hash lógico. FTS5 cumplió la meta de 300 ms y la cobertura siguió en 86,96 %.

Los archivos [lote-grafos.json](evidencias/lote-grafos.json) y [mcp-grafos.json](evidencias/mcp-grafos.json) contienen las salidas originales de esta repetición y sus 50 muestras por vía. Para repetir la versión histórica de SQLite, usar el código del commit `5898478`.

## Corrida de Grafos en PostgreSQL 16

El lote en Docker preservó **120 de 138 adjuntos citables** y almacenó **5.456 pasajes**, de los que 5.424 tienen página o lámina. Las cinco consultas devolvieron resultados. El p95 de PostgreSQL fue **15,271 ms** y el barrido en memoria registró **10,938 ms**. La construcción indexada tardó **53,644 s**, incluida la extracción, exportación e inserción verificada en PostgreSQL. La segunda lectura y reconstrucción de Parquet coincidió con el hash lógico leído de la base. El [registro original](evidencias/estudio-postgres.json) contiene las 50 muestras por vía. Esta ejecución usa Docker y una conexión SQL por red interna. Las latencias históricas de FTS5 se preservan con sus condiciones de medición.
