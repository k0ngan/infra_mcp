import json
import sqlite3
from contextlib import closing
from functools import lru_cache
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qs, urlsplit

from indice import FACETS, open_index, search


INDEX = Path("/publico/busqueda.sqlite")


@lru_cache(maxsize=256)
def payload(_generation, query, filters, offset, view):
    with closing(open_index(INDEX)) as db:
        limits = {"ramos": 9, "archivos": 10}
        data = search(db, query, dict(filters), offset, limit=limits.get(view, 36), view=view)
    return json.dumps(data, ensure_ascii=False, separators=(",", ":")).encode()


class Handler(BaseHTTPRequestHandler):
    def log_message(self, *_):
        pass

    def reply(self, status, data):
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Cache-Control", "no-store")
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def do_GET(self):
        route = urlsplit(self.path)
        if route.path != "/biblioteca/busqueda":
            return self.reply(404, b'{"error":"Ruta desconocida"}')
        try:
            params = parse_qs(route.query, max_num_fields=12)
            query = params.get("q", [""])[0][:180]
            offset = int(params.get("desde", ["0"])[0])
            view = params.get("vista", [""])[0]
            if not 0 <= offset <= 1_000_000 or view not in {"", "ramos", "archivos"}:
                raise ValueError("Rango invalido")
            filters = tuple((key, params[key][0][:180]) for key in FACETS if key in params)
        except ValueError:
            return self.reply(400, b'{"error":"Consulta invalida"}')
        try:
            generation = INDEX.stat()
            return self.reply(200, payload((generation.st_ino, generation.st_mtime_ns), query, filters, offset, view))
        except (OSError, sqlite3.Error):
            return self.reply(503, b'{"error":"Indice en preparacion"}')


if __name__ == "__main__":
    ThreadingHTTPServer(("0.0.0.0", 8092), Handler).serve_forever()
