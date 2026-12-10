# Ambiente reproducible de la plataforma.
#
# Dos cosas viven aca adentro y no se dan por supuestas en la maquina de nadie:
# Node en una version fija y una instalacion de LaTeX capaz de compilar las
# guias. El MCP de Canvas entra por `npm ci`, fijado por commit en el
# package-lock, no por una carpeta hermana del disco.
#
# Lo que NO entra es el modelo, y eso sigue siendo verdad de esta imagen: meter
# los pesos aca adentro (entre 3 y 7 GB segun el modelo) la haria inmanejable.
# Lo que cambio es donde corre Ollama: ya no en el anfitrion, sino en su propio
# contenedor (servicio `ollama` del docker-compose.yml), con la carpeta de pesos
# del anfitrion montada y la GPU pasada por `gpus: all`. Asi no se duplica un
# solo byte y sigue respondiendo en segundos. El detalle, en ese archivo.
FROM node:24-slim

# El conjunto minimo que compila el preambulo de web/src/latex.mjs:
#   - texlive-latex-base .......... pdflatex, hyperref
#   - texlive-latex-recommended ... geometry, fancyhdr, xcolor
#   - texlive-lang-spanish ........ babel con español
#   - texlive-fonts-recommended ... las fuentes que usa lmodern
#   - lmodern ..................... la tipografia del documento
# texlive-latex-extra (enumitem, booktabs) se deja fuera a proposito: son
# cientos de megas y el documento no los necesita.
RUN apt-get update \
 && apt-get install -y --no-install-recommends \
      texlive-latex-base \
      texlive-latex-recommended \
      texlive-lang-spanish \
      texlive-fonts-recommended \
      lmodern \
 && rm -rf /var/lib/apt/lists/*

WORKDIR /app

# Las dependencias primero: mientras package-lock.json no cambie, esta capa se
# reaprovecha y reconstruir la imagen tarda segundos.
COPY package.json package-lock.json ./
RUN npm ci --omit=dev
COPY --from=canvas /src /app/node_modules/mcp-canvas/src

COPY web ./web
# Las herramientas de mantencion entran a la imagen, y ya no es opcional: ahora
# que Ollama vive en su contenedor y no se publica al anfitrion, `npm run banco`
# solo puede medirlo desde aca adentro. Lo mismo vale para `npm run paridad`,
# que compara el cuadro de adopcion contra la base: la red de datos es interna.
COPY scripts ./scripts
COPY usuarios.example.json ./

# Las carpetas que se montan como volumenes. Se crean aca para que existan
# aunque alguien corra la imagen suelta, sin compose.
RUN mkdir -p /app/vaults /app/secretos /app/metricas

# Dentro del contenedor si se escucha en todas las interfaces: lo que aisla es
# el contenedor, y el puerto se publica a mano en docker-compose.yml.
#
# PLATAFORMA_COOKIES saca las cookies de Canvas a un volumen. Sin eso se
# escribirian en la capa del contenedor y habria que volver a pegarlas en cada
# `docker compose up`.
ENV PLATAFORMA_HOST=0.0.0.0 \
    PLATAFORMA_PUERTO=8080 \
    PLATAFORMA_COOKIES=/app/secretos \
    PLATAFORMA_SESIONES=/app/secretos/sesiones.json \
    PLATAFORMA_METRICAS=/app/metricas \
    PLATAFORMA_ENTREGAS=/app/entregas \
    OLLAMA_URL=http://ollama:11434 \
    PLATAFORMA_MODELO=gemma4:e4b

EXPOSE 8080

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:8080/api/salud').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"

CMD ["node", "web/src/servidor.mjs"]
