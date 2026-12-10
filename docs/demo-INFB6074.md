# Demostración funcional de la Plataforma de Estudio

## Ensayo registrado

El 10 de diciembre, el contenedor web y la capa de datos estaban operativos. Se ejecutaron las funciones de sincronización y generación del servicio web dentro del contenedor. Canvas devolvió 401 para la sesión usada en el ensayo. Con el vault ya sincronizado, la solicitud sobre autómatas finitos produjo un PDF con dos secciones redactadas por el modelo, dos citas y procedencia para ambas. El [registro del ensayo](evidencias/demo-grafos.json) contiene únicamente el resultado técnico.

## Secuencia de presentación

1. Desde el repositorio, ejecutar `docker compose ps` y abrir `http://127.0.0.1:8080`. Entrar con la cuenta propia y comprobar en Material que esté disponible Grafos y Lenguajes Formales.
2. Con la sesión vigente de Canvas, sincronizar el ramo y esperar que el trabajo termine. Mostrar el ramo actualizado y el resultado del trabajo. Si Canvas devuelve 401, renovar la sesión en la plataforma fuera de pantalla y repetir. Si sigue fallando, pasar al vault existente e indicar que la sincronización en vivo quedó pendiente.
3. Solicitar una guía sobre autómatas finitos con dos secciones. Mostrar cómo avanza el trabajo y abrir el PDF al terminar. Elegir una cita y ubicar su archivo en el ramo. Si el servicio de inferencia falla, mostrar el modo de extractos y explicar de dónde salen.
4. Abrir [los resultados](fase3.md) y explicar las dos metas. La reconstrucción conserva los identificadores y el índice cumple la meta de latencia. La cobertura queda por debajo del 90 %.

## Evidencia para la defensa

- Los [comandos de reproducción](fase3.md) reconstruyen el lote y vuelven a medir las cinco consultas.
- `npm test` comprueba, entre otros casos, validación de citas, compilación real de LaTeX y propiedad de trabajos por usuario. En la revisión local del 10 de diciembre pasaron 203 pruebas.
- El índice FTS5 es experimental. La guía usa el MCP y la procedencia del lote. La ubicación que conserva el índice no verifica por sí sola la página de cada afirmación.
