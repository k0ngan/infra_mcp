# Fase 3 del proyecto semestral INFB6074

La plataforma de estudio sincroniza Canvas por usuario, busca en el vault y redacta guías con fuentes. La fase 3 agrega un proceso por lotes que relee los adjuntos, escribe Parquet y crea un índice derivado para estudiar el costo de búsqueda. La guía sigue pasando por LaTeX y pdflatex.

## Reproducir la medición

Desde la raíz, con Python 3.9 o superior, SQLite con FTS5 y un vault sincronizado:

```powershell
python -m pip install -r scripts/requisitos-fase3.txt
$consultas = @('automata finito', 'gramatica', 'expresion regular', 'lenguaje formal', 'grafos')
python scripts/fase3.py $ramo --salida 'C:/Temp/infra-fase3' --consulta $consultas[0] --consulta $consultas[1] --consulta $consultas[2] --consulta $consultas[3] --consulta $consultas[4]
$env:CANVAS_BASE_URL = 'https://utem.instructure.com'
$env:CANVAS_VAULT_DIR = $vault
npm ci
node scripts/medir-mcp-fase3.mjs 31151 @consultas
```

Define `$ramo` como la ruta a la carpeta del ramo con `Descargas` y `$vault` como la raíz del vault de esa persona. Usa una carpeta de salida privada y corta en Windows. No subas el corpus, el índice ni el registro de procedencia a GitHub. El lote se identifica por su huella y contiene `parquet/curso=…/mes=…` e `indice.sqlite`. El mes corresponde a la modificación del archivo descargado, en UTC. El índice es un artefacto derivado local. PostgreSQL sigue almacenando usuarios, sesiones y el índice de la biblioteca pública.

```sql
SELECT cita, archivo, lugar, corrida
FROM pasajes
WHERE pasajes MATCH 'automata OR finito'
ORDER BY rank, rowid
LIMIT 10;
```

La tabla del índice conserva el archivo, localizador, huella del original y corrida de extracción por pasaje. PDF y PPTX conservan páginas y láminas. DOCX y texto plano se identifican por documento. Si queda solo el texto extraído previamente, se marca que carece de numeración. La guía lee el registro de su propio ramo y conserva la cita de Canvas, la corrida y las ubicaciones disponibles. Cuando una fuente tiene varias ubicaciones, el PDF indica su número y el resultado del trabajo devuelve la lista. Una cita a un documento completo no permite afirmar qué página respalda cada frase de la guía.

## Evidencia de la corrida de Grafos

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
