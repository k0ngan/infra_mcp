import argparse
import hashlib
import json
import re
import time
from collections import Counter
from datetime import datetime
from pathlib import Path
from zoneinfo import ZoneInfo

from catalogo import build_catalog
from estado import Estado
from indice import write_index


SECTIONS = {
    "Archivos": ("archivo", "file_id"),
    "Tareas": ("tarea", "assignment_id"),
    "Paginas": ("pagina", "page_id"),
    "Modulos": ("modulo", "module_id"),
}
START = "<!-- canvas:inicio -->"
END = "<!-- canvas:fin -->"
MAX_ATTACHMENT = 50_000_000
PUBLIC_FORMATS = {".pdf", ".txt"}


def children(directory, directories=False):
    if not directory.is_dir() or directory.is_symlink():
        return []
    return sorted(
        item for item in directory.iterdir()
        if not item.is_symlink() and (item.is_dir() if directories else item.is_file())
    )


def course_folders(vault):
    for folder in children(vault, directories=True):
        if re.match(r"^\d+-", folder.name) and (
            (folder / "Curso.md").is_file() or any((folder / section).is_dir() for section in SECTIONS)
        ):
            yield folder
        else:
            yield from (
                item for item in children(folder, directories=True)
                if re.match(r"^\d+-", item.name)
            )


def note(path, legacy=False):
    if not path.is_file() or path.is_symlink():
        return {}, ""
    try:
        text = path.read_text(encoding="utf-8-sig")
    except (FileNotFoundError, UnicodeDecodeError):
        return {}, ""
    parts = text.split("\n---\n", 1)
    if len(parts) != 2 or not parts[0].startswith("---\n"):
        return {}, ""
    _, marker, remainder = parts[1].partition(START)
    body, end, _ = remainder.partition(END)
    if (marker and not end) or (not marker and not legacy):
        return {}, ""
    if not marker:
        # Las primeras notas del MCP todavía no usaban los marcadores.
        body = parts[1]
    fields = dict(re.findall(r"^([a-z_]+): (.+)$", parts[0], re.M))
    return {k: v.strip().strip("'\"") for k, v in fields.items()}, body.strip()


def write_atomic(path, content):
    if path.is_file() and path.read_bytes() == content:
        return
    temporary = path.with_name(path.name + ".tmp")
    temporary.write_bytes(content)
    temporary.replace(path)


def store(directory, content):
    digest = hashlib.sha256(content).hexdigest()
    destination = directory / digest
    if not destination.is_file():
        write_atomic(destination, content)
    return digest


def archived_attachment(file, db, blobs):
    info = file.stat()
    if info.st_size > MAX_ATTACHMENT:
        return None
    stamp = f"{info.st_size}:{info.st_mtime_ns}"
    previous = db.huella_archivo(file, stamp)
    if previous and (blobs / previous).is_file():
        return previous
    with file.open("rb") as source:
        content = source.read(MAX_ATTACHMENT + 1)
    if len(content) > MAX_ATTACHMENT:
        return None
    digest = store(blobs, content)
    db.guardar_archivo(file, stamp, digest)
    return digest


def materials(course, course_id, legacy, bundle_only=False):
    bundle = course / "Material.json"
    if bundle.is_file() and not bundle.is_symlink():
        try:
            items = json.loads(bundle.read_text(encoding="utf-8"))
            for item in items:
                if isinstance(item, dict) and isinstance(item.get("body"), str):
                    if str(item.get("id", "")).isdecimal() and item.get("kind") in {group[0] for group in SECTIONS.values()}:
                        yield item
        except (OSError, ValueError, TypeError):
            pass
    if bundle_only:
        return
    for section, (kind, id_field) in SECTIONS.items():
        candidates = children(course / section)
        if legacy:
            candidates += children(course)
        for path in candidates:
            if path.suffix.lower() != ".md":
                continue
            fields, body = note(path, legacy)
            item_id = fields.get(id_field, "")
            if fields.get("tipo") == kind and fields.get("course_id") == course_id and item_id.isdecimal() and body:
                yield {"kind": kind, "id": item_id, "body": body}


def archive(vault, db, blobs, legacy=False, teacher_only=False):
    """Archiva un vault y devuelve el material docente que dejo fuera.

    Los descartes se cuentan por motivo porque antes se iban en silencio: un
    `Material.json` escrito por un MCP viejo —sin `origen_biblioteca`— sacaba el
    curso entero del catalogo sin que nada lo dijera.
    """
    skipped, incomplete = Counter(), set()
    for course in course_folders(vault):
        course_fields, course_body = note(course / "Curso.md", legacy)
        course_id, slug = course.name.split("-", 1)
        course_saved = course_fields.get("tipo") == "curso" and course_fields.get("course_id") == course_id
        if course_saved:
            title = course_body.split("\n", 1)[0].removeprefix("# ").strip()
            term = course_fields.get("term", "") or course_fields.get("semestre", "")
            db.guardar_curso(course_id, title, term)
            if course_fields.get("course_code"):
                db.guardar_codigo(course_id, course_fields["course_code"])
        downloads = {}
        for file in children(course / "Descargas") + (children(course / "Adjuntos") if legacy else []):
            file_id = file.name.split("-", 1)[0]
            if file_id.isdecimal():
                downloads.setdefault(file_id, []).append(file)
        for item in materials(course, course_id, legacy, bundle_only=teacher_only):
            item_id, kind, body = str(item["id"]), item["kind"], item["body"]
            origin = item.get("origen_biblioteca")
            if teacher_only and (kind, origin) not in (("archivo", "archivo_docente"), ("tarea", "enunciado_canvas")):
                skipped["sin procedencia docente"] += 1
                incomplete.add(course.name)
                continue
            if not course_saved:
                db.guardar_curso(course_id, slug, "", solo_si_falta=True)
                course_saved = True
            body_digest = store(blobs, body.encode("utf-8"))
            key = f"{course_id}/{kind}/{item_id}"
            attachments = [(p, p.suffix.lower()) for p in downloads.get(item_id, [])] if kind == "archivo" else []
            expected = item.get("digest") or ""
            if kind == "archivo" and isinstance(expected, str) and re.fullmatch(r"[a-f0-9]{64}", expected):
                path = vault / ".biblioteca-objetos" / expected
                if path.is_file() and not path.is_symlink():
                    attachments = [(path, item.get("extension") or "")]
            if teacher_only and kind == "archivo" and not attachments:
                skipped["sin el adjunto descargado"] += 1
                incomplete.add(course.name)
                continue
            for file, extension in attachments or [(None, "")]:
                digest = archived_attachment(file, db, blobs) if file else None
                if teacher_only and kind == "archivo" and (not expected or digest != expected):
                    skipped["con un adjunto que no calza con su digest"] += 1
                    incomplete.add(course.name)
                    continue
                version = hashlib.sha256(f"{body_digest}:{digest or ''}:{extension}".encode()).hexdigest()
                db.guardar_version(key, version, {
                    "course": course_id,
                    "title": body.split("\n", 1)[0].removeprefix("# "),
                    "body": body_digest,
                    "attachment": digest,
                    "extension": extension,
                    "kind": kind,
                })
                if teacher_only:
                    db.guardar_procedencia(key, version, origin, item.get("vinculado_a_tarea") is True)
    return skipped, incomplete


def public_entry(item, db, blobs):
    metadata = {}
    for key in ("titulo", "asignatura", "tipo", "semestre", "descripcion", "palabras"):
        value = item.get(key, "")
        if not isinstance(value, str):
            raise ValueError(f"Campo público inválido: {key}")
        metadata[key] = value.strip()
    if not all(metadata[key] for key in ("titulo", "asignatura", "tipo")):
        raise ValueError("Cada entrada pública necesita titulo, asignatura y tipo")
    key, version = item["clave"], item["version"]
    row = db.version(key, version)
    if row is None:
        return None, None
    body, attachment, extension = row["body"], row["attachment"], row["extension"]
    if item.get("publicar") == "texto":
        return {**metadata, "texto": (blobs / body).read_text(encoding="utf-8")}, None
    if item.get("publicar") == "adjunto" and attachment and extension in PUBLIC_FORMATS:
        filename = attachment + extension
        return {**metadata, "url": f"/biblioteca/datos/documentos/{filename}",
                "visor": "pdf" if extension == ".pdf" else "texto"}, (attachment, filename)
    raise ValueError(f"Formato de publicación inválido para {key}")


def previous_term(current=""):
    if not current:
        now = datetime.now(ZoneInfo("America/Santiago"))
        current = f"{now.year}-{'2' if now.month >= 7 else '1'}"
    if not re.fullmatch(r"20\d{2}-[12]", current):
        raise ValueError("El semestre actual debe tener formato AAAA-1 o AAAA-2")
    year, half = current.split("-")
    return f"{year}-1" if half == "2" else f"{int(year) - 1}-2"


def publish(manifest, public, db, blobs, academic=False, workspace=None, assignment_term=None,
            historical=False, sqlite_index=False):
    documents = public / "documentos"
    documents.mkdir(parents=True, exist_ok=True)
    entries = []
    assets = {}
    seen = set()
    removals = manifest.with_name("retiros.json")
    withdraw = set(json.loads(removals.read_text(encoding="utf-8"))) if removals.is_file() else set()
    approved = json.loads(manifest.read_text(encoding="utf-8-sig"))
    if not isinstance(approved, list) or any(not isinstance(item, dict) for item in approved):
        raise ValueError("El manifiesto público debe ser una lista de entradas")
    for item in approved if assignment_term is None and not historical else []:
        entry, asset = public_entry(item, db, blobs)
        if entry is None:
            if "clave" in item:
                print(f"Versión aprobada aún no archivada: {item['clave']}", flush=True)
            continue
        if entry.get("url") in withdraw:
            continue
        identity = (asset[0], item["asignatura"]) if asset else (item["clave"],)
        if identity in seen:
            continue
        seen.add(identity)
        entries.append(entry)
        if asset:
            assets[asset[1]] = asset[0]
    for existing in children(documents):
        if existing.name not in assets:
            existing.unlink()
    for filename, digest in assets.items():
        destination = documents / filename
        if not destination.is_file():
            write_atomic(destination, (blobs / digest).read_bytes())
    if academic:
        entries.extend(build_catalog(db, blobs, public, workspace, store, archived_attachment,
                                     write_atomic, withdraw, assignment_term, historical))
        # El índice consultable vive en Postgres y lo carga datos/cargar_indice.py
        # desde el catalogo.json que se escribe abajo. El FTS5 sólo se construye
        # cuando se va a medir la paridad contra él.
        entries = write_index(entries, public / "busqueda.sqlite" if sqlite_index else None,
                              blobs.parent / "Catalogo.md", write_atomic)
    data = json.dumps(entries, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
    write_atomic(public / "catalogo.json", data)
    return len(entries)


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--vault", type=Path, default=Path("/vault"))
    parser.add_argument("--vaults-usuarios", type=Path)
    parser.add_argument("--vault-historico", type=Path)
    parser.add_argument("--vault-aportes", type=Path)
    parser.add_argument("--proyecto", type=Path)
    parser.add_argument("--academico", action="store_true")
    parser.add_argument("--solo-docentes", action="store_true")
    parser.add_argument("--incluir-archivo-historico", action="store_true")
    parser.add_argument("--semestre-actual", default="")
    parser.add_argument("--privado", type=Path, default=Path("/privado"))
    parser.add_argument("--publico", type=Path, default=Path("/publico"))
    parser.add_argument("--manifest", type=Path, default=Path(__file__).with_name("publicados.json"))
    parser.add_argument("--intervalo", type=int, default=0)
    parser.add_argument("--listar", action="store_true")
    parser.add_argument("--ver", nargs=2, metavar=("CLAVE", "VERSIÓN"))
    # El buscador FTS5 quedó detrás del profile `paridad`: es con lo que se mide
    # el índice de Postgres y a donde volver si resultara peor. Construir su
    # SQLite en cada vuelta del ciclo ya no tiene sentido, así que se pide.
    parser.add_argument("--indice-sqlite", action="store_true",
                        help="además del catalogo.json, construye el índice FTS5 para medir paridad")
    args = parser.parse_args()
    if args.intervalo < 0:
        parser.error("--intervalo debe ser mayor o igual que cero")
    if args.solo_docentes and not (args.academico and args.vault_aportes):
        parser.error("--solo-docentes requiere --academico y --vault-aportes")
    if args.incluir_archivo_historico and not args.solo_docentes:
        parser.error("--incluir-archivo-historico requiere --solo-docentes para los aportes nuevos")
    blobs = args.privado / "objetos"
    blobs.mkdir(parents=True, exist_ok=True)
    db = Estado(args.privado / "archivo-estado.json").cargar()
    if args.listar:
        for row in db.listar():
            print(*row, sep="\t")
        return
    if args.ver:
        row = db.version(*args.ver)
        if row is None:
            parser.error("No existe esa versión archivada")
        print((blobs / row["body"]).read_text(encoding="utf-8"))
        if row["attachment"]:
            print(f"\nAdjunto {row['extension']}: {blobs / row['attachment']}")
        return
    previous, warned = None, None
    while True:
        try:
            legacy = {args.vault, args.vault_historico}
            vaults = [args.vault, args.vault_historico, args.vault_aportes]
            if args.vaults_usuarios:
                vaults.extend(user / "Canvas" for user in children(args.vaults_usuarios, directories=True))
            if args.solo_docentes:
                vaults = [args.vault_aportes]
            skipped, incomplete = Counter(), set()
            for vault in vaults:
                if vault and vault.is_dir() and not vault.is_symlink():
                    saltados, cursos = archive(vault, db, blobs, legacy=(vault in legacy),
                                               teacher_only=args.solo_docentes)
                    skipped += saltados
                    incomplete |= cursos
            counts = (
                *db.conteos(),
                publish(args.manifest, args.publico, db, blobs, args.academico, args.proyecto,
                        previous_term(args.semestre_actual)
                        if args.solo_docentes and not args.incluir_archivo_historico else None,
                        args.incluir_archivo_historico, args.indice_sqlite),
            )
            # Aquí iba el commit: el estado se persiste al cerrar el ciclo, no
            # por item, así que una vuelta interrumpida no deja medio archivo.
            db.guardar()
            if counts != previous:
                print("Cursos: %d. Recursos: %d. Versiones: %d. Públicos: %d." % counts, flush=True)
                previous = counts
            # Lo que el filtro docente dejo fuera se dice una vez y se repite solo
            # si cambia: en un ciclo de 60 s, repetirlo cada vuelta es ruido.
            aviso = ", ".join(f"{cantidad} {motivo}" for motivo, cantidad in sorted(skipped.items()))
            if aviso and aviso != warned:
                print(f"Material docente sin archivar en {len(incomplete)} curso(s): {aviso}."
                      " Vuelve a sincronizarlos desde el formulario de aportes.", flush=True)
            warned = aviso
        except (OSError, ValueError, KeyError) as error:
            if not args.intervalo:
                raise
            print(f"No se pudo actualizar la biblioteca: {error}", flush=True)
        if not args.intervalo:
            return
        time.sleep(args.intervalo)


if __name__ == "__main__":
    main()
