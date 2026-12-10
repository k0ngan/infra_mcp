FROM python:3.13-alpine
RUN apk add --no-cache poppler-utils tzdata
RUN printf '%s\n' 'xlrd==2.0.2 --hash=sha256:ea762c3d29f4cca48d82df517b6d89fbce4db3107f9d78713e48cd321d5c9aa9' \
  | pip install --no-cache-dir --only-binary=:all: --require-hashes -r /dev/stdin
WORKDIR /biblioteca
