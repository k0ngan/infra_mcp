# Guion de defensa de la Biblioteca Pública UTEM y la Página de Estudio

Ensayo de nueve minutos para las 13 diapositivas de la [presentación final](presentacion-final-INFB6074.pptx). Ten abiertas la [Biblioteca Pública](http://127.0.0.1:8788/biblioteca/) y la [Página de Estudio](http://127.0.0.1:8080/), con la sesión privada iniciada antes de proyectar.

## 0:00–0:55 · Diapositivas 1 y 2 · Problema

«El material de una carrera queda repartido entre cursos, archivos y semestres. La biblioteca reúne recursos autorizados para que cualquiera pueda buscarlos y abrirlos. La Página de Estudio organiza el material privado de cada estudiante y genera guías que indican qué fuentes se usaron».

## 0:55–2:05 · Diapositivas 3 y 4 · Arquitectura y publicación

«El archivador Python lee históricos y aportes en un contenedor sin red. Agrupa copias idénticas por huella SHA-256 dentro de cada ramo y aplica los criterios de publicación. El catálogo filtrado y sus vistas pasan al volumen público. El servicio de datos carga ese catálogo en PostgreSQL 16 y Nginx sirve las páginas y reenvía las búsquedas. PostgreSQL cambia la generación del índice en una transacción, de modo que cada lector ve una versión consistente».

## 2:05–4:10 · Diapositivas 5 a 8 · Experimento y demo pública

«Comparamos el acceso a través de Nginx con el acceso directo al servicio de datos. Ambos consultaron el mismo índice. Hicimos cinco búsquedas con diez repeticiones por ruta, alternando el orden. Las 50 respuestas coincidieron en contenido, orden y facetas. En la corrida de las láminas, el p95 fue 8,179 milisegundos vía Nginx y 8,944 por acceso directo. El resultado corresponde a carga secuencial dentro de Docker Compose».

**En pantalla.** Abre la biblioteca, busca `sql`, muestra los 21 resultados, aplica el tipo **Archivo** y muestra los 17 restantes. Abre un PDF y señala los datos de clasificación. Vuelve a la diapositiva 8 y menciona las 13 pruebas de biblioteca y el alcance del ensayo.

## 4:10–5:20 · Diapositivas 9 y 10 · Página de Estudio y procedencia

«El conector MCP organiza el material de Canvas en un vault por usuario. La web recupera fuentes, solicita la redacción al modelo configurado y compila la guía con LaTeX. En paralelo, un lote extrae texto de los adjuntos y guarda Parquet por ramo y mes. PostgreSQL indexa los pasajes con tsvector y GIN. Cada pasaje conserva su archivo, su huella, la corrida y la página o lámina cuando está disponible».

**Ajuste para la diapositiva 9.** La instancia levantada usa Ollama local. Becrux por Tailscale es una opción de despliegue. Usa esa distinción al hablar o actualiza la frase de la lámina antes de la defensa.

## 5:20–7:55 · Diapositivas 11 y 12 · Medición y demo privada

«En la corrida de Grafos de la presentación, PostgreSQL obtuvo un p95 de 15,271 milisegundos y el barrido en memoria 10,938. Las rutas aplican formas de búsqueda distintas. El resultado del índice quedó bajo la meta de 300 milisegundos. Pudimos citar 120 de 138 adjuntos, un 86,96 %, por debajo de la meta del 90 %. De 5.456 pasajes, 5.424 conservaron página o lámina. El lote de esa corrida tardó 53,644 segundos».

**En pantalla.** En **Material**, selecciona **Grafos y Lenguajes Formales**. Solicita una guía breve de dos secciones sobre autómatas finitos y abre el PDF cuando termine. Señala **Material citado** y ubica una de las fuentes. Ten abierta la guía existente `Guia - automatas finitos deterministas - 2026-11-23.pdf` del ramo para mostrar las citas si la generación toma más tiempo. Esa guía de respaldo es anterior al ensayo registrado de dos citas.

«En el ensayo documentado, Canvas respondió HTTP 401. La guía pudo generarse desde el material que ya estaba en el vault y se verificó un PDF con dos citas. La sincronización en vivo se puede mostrar si hay una sesión vigente».

## 7:55–9:00 · Diapositiva 13 · Cierre

«La biblioteca permite encontrar y abrir material autorizado. La Página de Estudio convierte fuentes privadas de un ramo en una guía consultable con citas. Los próximos pasos son comprobar la sincronización y los aportes autorizados en vivo, ampliar la cobertura citable y medir la concurrencia».

## Preguntas para la defensa

- **¿Por qué usar PostgreSQL si el barrido fue más rápido?** PostgreSQL persiste los pasajes y permite acotar consultas por usuario, ramo y corrida, con ranking y referencias a sus ubicaciones. El barrido fue más rápido en este corpus y la medición se hizo con carga secuencial.
- **¿Una cita valida cada frase de la guía?** La cita identifica un documento. El registro de procedencia agrega las ubicaciones disponibles para revisar el material.
- **¿El proxy mejoró el rendimiento?** Esta corrida midió latencias cercanas y verificó igualdad de respuestas. Una afirmación causal sobre rendimiento requiere ensayos adicionales.

## Comprobaciones y pendientes antes de exponer

- **Demo pública lista.** Portada y PDF respondieron HTTP 200. Se repitieron los conteos de 758 recursos, 21 resultados para SQL y 17 filtrados. Las 50 respuestas volvieron a coincidir. El p95 de esta repetición fue 3,236 ms por Nginx y 3,755 ms directo. Usa las cifras de la corrida original al explicar las gráficas.
- **Estudio operativo.** La portada respondió HTTP 200 y el modelo local configurado figura disponible. Se verificó un PDF de respaldo de tres páginas con material citado. El lote de Grafos reprodujo los conteos y obtuvo resultados para las cinco consultas. La repetición registró un p95 de 9,106 ms en PostgreSQL y 8,369 ms en memoria. Pasaron 203 pruebas de aplicación y 13 de biblioteca.
- **Pendiente de ensayo autenticado.** Con una sesión vigente, prueba la sincronización de Grafos y genera una guía nueva antes de exponer. Para mostrar un aporte, prepara una cuenta autorizada y un archivo con permiso de publicación. El archivador informó casos pendientes por adjunto faltante o procedencia docente sin acreditar.
- **Paridad SQLite y PostgreSQL.** La revisión actual encontró diferencias relevantes en 3 de 84 consultas comparadas, todas para `z`. La verificación de 50 pares de Nginx y acceso directo compara dos caminos hacia PostgreSQL.
- **Entrega académica.** Están el [informe final de 11 páginas](informe-final.pdf), la [presentación de 13 diapositivas](presentacion-final-INFB6074.pptx), el [recorrido de la demo](demo-INFB6074.md) y la [reproducción de la fase 3](fase3.md). Confirma en la pauta el tiempo oficial, los archivos y el canal de entrega. El repositorio carece de una pauta identificable.
