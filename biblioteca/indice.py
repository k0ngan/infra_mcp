import hashlib
import json
import re
import sqlite3
from contextlib import closing
from pathlib import Path

from catalogo import normalize


STOP = set("a al con de del el en la las los para por que se un una y".split())
TOPICS = {
    "Pauta": r"\bpautas?(?=\b|\d)",
    "Prueba": r"\b(?:pruebas?|certamen|examen|control)(?=\b|\d)",
    "SQL": r"\bsql\b",
    "Base de datos": r"\bbases? de datos\b",
    "Laboratorio": r"\b(?:laboratorios?|lab)(?=\b|\d)",
    "Ejercicios": r"\bejercicios?\b",
    "Modelamiento": r"\bmodelamiento|\bmodelado",
    "Electromagnetismo": r"\belectromagnetismo\b",
    "Visualización": r"\bvisualizacion\b",
    "Matemáticas": r"\bmatematicas?\b",
    "Cálculo": r"\bcalculo\b",
    "Álgebra": r"\balgebra\b",
}
FACETS = {"ramo": "asignatura", "semestre": "semestres", "tipo": "tipo", "tema": "temas"}
COURSE_DESCRIPTIONS = {
    "FISC8040": "Campos, fuerzas eléctricas y magnetismo.",
    "INFB6075": "Gráficos, tableros y comunicación de datos.",
    "INFB6065": "Modelos de datos, SQL y prácticas de laboratorio.",
    "INFB6074": "Sistemas, paralelismo y procesamiento de datos.",
    "MATC8050": "Errores, aproximaciones y métodos de cálculo numérico.",
    "MATC0006": "Funciones de varias variables, derivadas e integración.",
    "MATC8041": "Clases, ejercicios y evaluaciones de cálculo avanzado.",
    "MATC8030": "Vectores, transformaciones lineales y espacios vectoriales.",
    "MATC8010": "Ejercicios y guías de práctica matemática.",
    "GLF": "Grafos, autómatas y lenguajes formales.",
    "INFB6063": "Señales y procesamiento digital.",
    "FISC0001": "Movimiento, fuerzas y mecánica clásica.",
    "MECB6040": "Aplicaciones de la mecánica en ingeniería.",
}


def words(value):
    return re.findall(r"[a-z0-9]+", normalize(value))


def slug(value):
    return "-".join(words(value))


def values(entry, key):
    value = entry.get(FACETS[key]) or (entry.get("semestre") if key == "semestre" else None)
    return value if isinstance(value, list) else [value] if value else []


def enrich(entry):
    text = " ".join([entry["titulo"], entry["asignatura"], *entry.get("alias", []), entry.get("palabras", "")])
    normalized = normalize(re.sub(r"([a-záéíóú])([A-ZÁÉÍÓÚ])", r"\1 \2", text)).replace("_", " ")
    return {**entry, "temas": [tag for tag, pattern in TOPICS.items() if re.search(pattern, normalized)]}


def open_index(path):
    return sqlite3.connect(Path(path).resolve().as_uri() + "?mode=ro&immutable=1", uri=True)


def write_index(entries, output, markdown, write_atomic):
    """Normaliza las entradas, escribe el `Catalogo.md` y, si se pide, el índice SQLite.

    `output=None` deja fuera la parte SQLite. Es como corre el archivador desde
    que el índice vive en Postgres: el buscador FTS5 ya no es el camino normal,
    sólo la vara con que se mide la paridad, así que se construye cuando se pide
    y no en cada vuelta del ciclo.
    """
    entries = [enrich(entry) for entry in entries]
    if output is None:
        return _write_markdown(entries, markdown, write_atomic)
    data = json.dumps(entries, ensure_ascii=False, separators=(",", ":"))
    fingerprint = hashlib.sha256(("3:" + data).encode()).hexdigest()
    try:
        with closing(open_index(output)) as current:
            same = current.execute("SELECT value FROM metadata WHERE key='fingerprint'").fetchone() == (fingerprint,)
    except sqlite3.Error:
        same = False
    if same and markdown.is_file():
        return entries
    options = {key: sorted({v for entry in entries for v in values(entry, key)}) for key in FACETS}
    temporary = output.with_suffix(".tmp")
    temporary.unlink(missing_ok=True)
    if not same:
        db = sqlite3.connect(temporary)
        try:
            db.executescript("""
                CREATE TABLE metadata (key TEXT PRIMARY KEY, value TEXT);
                CREATE TABLE resources (id INTEGER PRIMARY KEY, data TEXT);
                CREATE TABLE facets (key TEXT, value TEXT, resource INTEGER, PRIMARY KEY (key, value, resource));
                CREATE INDEX facets_resource ON facets(resource);
                CREATE VIRTUAL TABLE terms USING fts5(title, body, tokenize='unicode61 remove_diacritics 2', prefix='2 3 4');
            """)
            with db:
                db.executemany("INSERT INTO metadata VALUES (?, ?)",
                               [("fingerprint", fingerprint), ("options", json.dumps(options, ensure_ascii=False))])
                for ident, entry in enumerate(entries, 1):
                    brief = {key: value for key, value in entry.items() if key not in {"palabras", "alias"}}
                    db.execute("INSERT INTO resources VALUES (?, ?)", (ident, json.dumps(brief, ensure_ascii=False)))
                    metadata = " ".join([entry["titulo"], entry["asignatura"], entry["tipo"],
                        entry.get("codigo", ""), entry.get("extension", ""), *entry.get("alias", []), *entry["temas"],
                        *values(entry, "semestre")])
                    content = " ".join(entry.get(key, "") or "" for key in ("palabras", "descripcion", "texto"))
                    separated = re.sub(r"([a-záéíóú])([A-ZÁÉÍÓÚ0-9])", r"\1 \2", metadata)
                    if separated != metadata:
                        metadata += " " + separated
                    db.execute("INSERT INTO terms(rowid, title, body) VALUES (?, ?, ?)", (ident, metadata, content))
                    db.executemany("INSERT OR IGNORE INTO facets VALUES (?, ?, ?)",
                        [(key, value, ident) for key in FACETS for value in values(entry, key)])
        finally:
            db.close()
        temporary.replace(output)
    return _write_markdown(entries, markdown, write_atomic)


def _write_markdown(entries, markdown, write_atomic):
    lines = ["# Índice de la Biblioteca UTEM", ""]
    for entry in entries:
        title = " ".join(entry["titulo"].split()).replace("[", "\\[").replace("]", "\\]")
        url = entry.get("url")
        link = f"[{title}]({url})" if url else title
        tags = [slug(value) for key in FACETS for value in values(entry, key)]
        lines.append(f"- {link} · " + " ".join("#" + tag for tag in dict.fromkeys(tags) if tag))
    write_atomic(markdown, ("\n".join(lines) + "\n").encode())
    return entries


def search(db, query="", filters=None, offset=0, limit=36, view=""):
    tokens = [word for word in words(query[:180]) if word not in STOP][:14]
    if not tokens:
        tokens = words(query[:180])[:1]
    args = []
    joins = ""
    ranking = "r.id"
    if tokens:
        joins = "JOIN (SELECT rowid, bm25(terms, 4.0, 1.0) AS score FROM terms WHERE terms MATCH ?) f ON f.rowid=r.id"
        args.append(" AND ".join(f'"{token}"' if token.isdecimal() else f'"{token}"*' for token in tokens))
        ranking = "f.score, r.id"
    conditions = []
    if view in {"ramos", "archivos"}:
        conditions.append("json_extract(r.data, '$.tipo') NOT IN ('Módulo', 'Página de curso')")
    for key, value in (filters or {}).items():
        if key in FACETS and value:
            conditions.append("r.id IN (SELECT resource FROM facets WHERE key=? AND value=?)")
            args.extend((key, value))
    where = " WHERE " + " AND ".join(conditions) if conditions else ""
    tables = f"FROM resources r {joins}"
    source = tables + where
    options = json.loads(db.execute("SELECT value FROM metadata WHERE key='options'").fetchone()[0])
    if view in {"ramos", "archivos"}:
        options["tipo"] = [kind for kind in options["tipo"] if kind not in {"Módulo", "Página de curso"}]
    if view == "ramos":
        courses = db.execute(f"""
            SELECT f_ramo.value, COUNT(DISTINCT r.id), MAX(json_extract(r.data, '$.codigo')),
                   GROUP_CONCAT(DISTINCT f_semestre.value), MAX(f_semestre.value)
            {tables}
            JOIN facets f_ramo ON f_ramo.resource=r.id AND f_ramo.key='ramo'
            LEFT JOIN facets f_semestre ON f_semestre.resource=r.id AND f_semestre.key='semestre'
            {where} GROUP BY f_ramo.value
        """, args).fetchall()
        courses.sort(key=lambda item: normalize(item[0]))
        courses.sort(key=lambda item: item[4] or "", reverse=True)
        return {"total": len(courses), "opciones": options, "ramos": [
            {"nombre": name, "cantidad": count,
             "codigo": code if code and re.fullmatch(r"[A-Z]{4}\d{3,5}", code) else "",
             "descripcion": COURSE_DESCRIPTIONS.get(code, ""),
             "semestres": sorted(terms.split(","), reverse=True) if terms else []}
            for name, count, code, terms, _ in courses[offset:offset + limit]
        ]}
    if view == "archivos" and not tokens:
        ranking = """CASE json_extract(r.data, '$.tipo')
            WHEN 'Guía de estudio' THEN 0 WHEN 'Prueba' THEN 1 WHEN 'Ejercicio' THEN 2
            WHEN 'Actividad' THEN 3 ELSE 4 END, r.id"""
    count = db.execute("SELECT COUNT(*) " + source, args).fetchone()[0]
    rows = db.execute(f"SELECT r.data {source} ORDER BY {ranking} LIMIT ? OFFSET ?", [*args, limit, offset])
    matches = [json.loads(row[0]) for row in rows]
    relation_rows = db.execute(f"""
        WITH matches AS (SELECT r.id {source}),
        counts AS (SELECT key, value, COUNT(*) AS amount FROM facets JOIN matches ON resource=matches.id
                   GROUP BY key, value),
        ranked AS (SELECT *, ROW_NUMBER() OVER (PARTITION BY key ORDER BY amount DESC,value) AS pos FROM counts)
        SELECT key,value,amount FROM ranked WHERE pos <= 6 ORDER BY key,pos
    """, args)
    return {"total": count, "recursos": matches, "relaciones": [
        {"filtro": key, "valor": value, "cantidad": amount} for key, value, amount in relation_rows
    ], "opciones": options}
