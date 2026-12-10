# Demostración de la Biblioteca Pública UTEM

## Flujo de consulta

1. Desde la raíz del repositorio, comprobar el despliegue con `docker compose ps`. Abrir `http://127.0.0.1:8788/biblioteca/`.
2. Buscar `sql`. En el ensayo del 10 de diciembre hubo 21 coincidencias en la vista de archivos. Elegir el tipo **Archivo**. En ese ensayo quedaron 17 coincidencias del tipo seleccionado. Los conteos pueden variar con el catálogo.
3. Abrir un PDF del catálogo. Mostrar el visor y sus datos de clasificación sin proyectar información personal.
4. Mostrar el diagrama del informe y explicar el recorrido desde el archivo privado hasta el volumen publicado. El archivador corre sin red. Nginx sirve las vistas y el servicio de datos consulta PostgreSQL.
5. Presentar los resultados del ensayo. Las 50 respuestas por Nginx coincidieron con las del servicio interno. El p95 fue de 8,179 ms por Nginx y 8,944 ms por acceso directo.

El flujo público se comprobó por HTTP. Una demostración de aporte autenticado necesita una cuenta autorizada y material con permiso de publicación.

## Reproducción del experimento

Con el entorno de Compose operativo y el catálogo ya publicado, ejecutar desde PowerShell:

```powershell
Get-Content scripts/medir-biblioteca.mjs -Raw -Encoding UTF8 |
  docker compose exec -T web node --input-type=module -
python -m unittest discover -s biblioteca -p 'test_*.py'
```

El contenedor web sirve de cliente de medición y alcanza las dos rutas internas. El script calienta una vez cada ruta por término, alterna el orden y guarda las latencias individuales y los conteos. El [registro original](evidencias/biblioteca.json) contiene 50 pares y las verificaciones de portada, catálogo, filtro y PDF. Las 13 pruebas de biblioteca pasaron en la revisión local.

## Defensa técnica

- El archivador lee el histórico privado y los aportes. El servicio de búsqueda indexa el catálogo filtrado que dejó el archivador.
- La promoción transaccional permite cambiar de generación mientras los lectores continúan con su snapshot.
- El ensayo compara dos rutas hacia el mismo índice. La comparación de motores SQLite/PostgreSQL se describe en el README y se reproduce con el perfil de paridad.
- La latencia reportada corresponde a la red local de Compose. Queda por medir concurrencia, publicación a consulta y acceso por Internet.
