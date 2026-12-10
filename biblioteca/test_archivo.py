import hashlib
import json
import sqlite3
import subprocess
import sys
import tempfile
import unittest
from contextlib import closing
from pathlib import Path

from archivo import write_atomic
from estado import Estado
from indice import open_index, search, write_index


def write_note(target, kind, body, field=None):
    target.parent.mkdir(parents=True, exist_ok=True)
    extra = f"{field}: 7\n" if field else ""
    target.write_text(
        f"---\ntipo: {kind}\ncourse_id: 42\n{extra}---\n"
        f"<!-- canvas:inicio -->\n{body}\n<!-- canvas:fin -->\nNota privada",
        encoding="utf-8",
    )


class ArchiveTest(unittest.TestCase):
    def test_publication_requires_teacher_provenance_and_limits_assignments(self):
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp)
            vault = root / "aportes"
            public = root / "publico"
            manifest = root / "publicados.json"
            manifest.write_text("[]", encoding="utf-8")
            objects = vault / ".biblioteca-objetos"
            objects.mkdir(parents=True)
            for ident, term in (("40", "2025-2"), ("41", "2026-1"), ("42", "2026-2")):
                course = vault / f"{ident}-taller"
                course.mkdir()
                (course / "Curso.md").write_text(
                    f"---\ntipo: curso\ncourse_id: {ident}\nterm: {term}\n---\n"
                    "<!-- canvas:inicio -->\n# MATC8010: Taller de Matemática\n<!-- canvas:fin -->\n",
                    encoding="utf-8",
                )
                items = [{"id": 1, "kind": "tarea", "origen_biblioteca": "enunciado_canvas",
                          "body": f"# Consigna {term}\nExplica el procedimiento completo con ejemplos para esta actividad {term}."}]
                for number, title, origin, linked in (
                    (2, "Apunte", "archivo_docente", False),
                    (3, "Instrucciones", "archivo_docente", True),
                    (4, "Respuesta de estudiante", "archivo_docente", False),
                    (5, "Origen desconocido", None, False),
                ):
                    content = f"select '{title} {term}';".encode()
                    digest = hashlib.sha256(content).hexdigest()
                    (objects / digest).write_bytes(content)
                    items.append({"kind": "archivo", "id": number, "body": f"# {title} {term}",
                                  "origen_biblioteca": origin, "vinculado_a_tarea": linked,
                                  "extension": ".sql", "digest": digest})
                (course / "Material.json").write_text(json.dumps(items), encoding="utf-8")
            command = [sys.executable, "-B", str(Path(__file__).with_name("archivo.py")), "--academico",
                       "--solo-docentes", "--vault-aportes", str(vault), "--privado", str(root / "privado"),
                       "--publico", str(public), "--manifest", str(manifest), "--semestre-actual"]
            for current, previous in (("2026-2", "2026-1"), ("2026-1", "2025-2")):
                subprocess.run([*command, current], check=True, capture_output=True)
                entries = json.loads((public / "catalogo.json").read_text(encoding="utf-8"))
                self.assertEqual({entry["titulo"] for entry in entries}, {
                    "Apunte 2025-2", "Apunte 2026-1", "Apunte 2026-2", f"Consigna {previous}", f"Instrucciones {previous}",
                })
                self.assertEqual(len(list((public / "vistas").iterdir())), 5)

            legacy_command = [argument for argument in command[:-1] if argument != "--solo-docentes"]
            subprocess.run(legacy_command, check=True, capture_output=True)
            subprocess.run([*command[:-1], "--incluir-archivo-historico"], check=True, capture_output=True)
            entries = json.loads((public / "catalogo.json").read_text(encoding="utf-8"))
            self.assertEqual({entry["titulo"] for entry in entries}, {
                f"{title} {term}" for term in ("2025-2", "2026-1", "2026-2")
                for title in ("Apunte", "Consigna", "Instrucciones", "Origen desconocido")
            })

    def test_course_browse_lists_files_and_prioritizes_guides(self):
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp)
            index = root / "busqueda.sqlite"
            entries = [
                {"titulo": "App de Métodos Numéricos", "tipo": "Módulo"},
                {"titulo": "Guía de Métodos", "tipo": "Guía de estudio"},
                *({"titulo": f"Apunte {i}", "tipo": "Archivo"} for i in range(10)),
            ]
            for entry in entries:
                entry.update(asignatura="Métodos Numéricos Clásicos", codigo="MATC8050", semestres=["2026-2"])
            write_index(entries, index, root / "Catalogo.md", write_atomic)
            with closing(open_index(index)) as db:
                courses = search(db, filters={"semestre": "2026-2"}, view="ramos")
                self.assertEqual(courses["total"], 1)
                self.assertEqual(courses["ramos"][0]["cantidad"], 11)
                self.assertEqual(courses["ramos"][0]["semestres"], ["2026-2"])
                files = search(db, view="archivos", limit=10)
                self.assertEqual(files["recursos"][0]["titulo"], "Guía de Métodos")
                self.assertEqual(len(search(db, view="archivos", limit=10, offset=10)["recursos"]), 1)
                self.assertEqual(search(db, "app", view="archivos")["total"], 0)

    def test_academic_catalog_merges_terms_and_preserves_distinct_files(self):
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp)
            vault = root / "vault"
            public = root / "public"
            manifest = root / "publicados.json"
            manifest.write_text("[]", encoding="utf-8")
            for ident, term in (("42", "2023-1"), ("43", "2026-2")):
                course = vault / f"{ident}-taller"
                course.mkdir(parents=True)
                (course / "Curso.md").write_text(
                    f"---\ntipo: curso\ncourse_id: {ident}\ncourse_code: MATC8010\nterm: {term}\n---\n"
                    f"# MATC8010-101-TEORIA-{term}: TALLER DE MATEMATICA\n",
                    encoding="utf-8",
                )
                for number, title, data in (
                    ("1", f"Ejercicio {term}", "select 1;"),
                    ("2", f"Ejercicio nuevo {term}", f"select '{term}';"),
                    ("3", "Notas+controles", "calificaciones personales"),
                ):
                    notes = course / "Archivos"
                    notes.mkdir(exist_ok=True)
                    (notes / f"{number}.md").write_text(
                        f"---\ntipo: archivo\ncourse_id: {ident}\nfile_id: {number}\n---\n# {title}\n",
                        encoding="utf-8",
                    )
                    downloads = course / "Descargas"
                    downloads.mkdir(exist_ok=True)
                    (downloads / f"{number}-material.sql").write_text(data, encoding="utf-8")
            subprocess.run([
                sys.executable, "-B", str(Path(__file__).with_name("archivo.py")), "--academico",
                "--vault", str(vault), "--privado", str(root / "private"),
                "--publico", str(public), "--manifest", str(manifest),
                # El FTS5 ya no se construye en cada vuelta: esta prueba es la que
                # mide el buscador de paridad, así que lo pide explícitamente.
                "--indice-sqlite",
            ], check=True, capture_output=True)
            entries = json.loads((public / "catalogo.json").read_text(encoding="utf-8"))
            self.assertEqual(len(entries), 3)
            combined = [entry for entry in entries if len(entry["semestres"]) == 2]
            self.assertEqual([(entry["codigo"], entry["semestres"]) for entry in combined],
                             [("MATC8010", ["2026-2", "2023-1"])])
            self.assertEqual(len(list((public / "vistas").iterdir())), 3)
            with closing(open_index(public / "busqueda.sqlite")) as db:
                results = search(db, "taller de matematicas")
                self.assertEqual(results["total"], 3)
                grouped = search(db, view="ramos")["ramos"]
                self.assertEqual([(entry["cantidad"], entry["semestres"]) for entry in grouped],
                                 [(3, ["2026-2", "2023-1"])])
                self.assertEqual(search(db, "taller", {"semestre": "2026-2"}, limit=1)["total"], 2)
                self.assertEqual(search(db, "taller prueba")["total"], 0)
                self.assertIn(
                    {"filtro": "ramo", "valor": "Taller de Matemáticas", "cantidad": 3},
                    results["relaciones"],
                )
            markdown = (root / "private" / "Catalogo.md").read_text(encoding="utf-8")
            self.assertIn("#taller-de-matematicas #2026-2 #2023-1", markdown)
            withdrawn = combined[0]["url"]
            (root / "retiros.json").write_text(json.dumps([withdrawn]), encoding="utf-8")
            for _ in range(2):
                subprocess.run([
                    sys.executable, "-B", str(Path(__file__).with_name("archivo.py")), "--academico",
                    "--vault", str(vault), "--privado", str(root / "private"),
                    "--publico", str(public), "--manifest", str(manifest),
                ], check=True, capture_output=True)
                updated = json.loads((public / "catalogo.json").read_text(encoding="utf-8"))
                self.assertNotIn(withdrawn, [entry["url"] for entry in updated])
                self.assertFalse((public / "vistas" / withdrawn.rsplit("/", 1)[-1]).exists())

    def test_incremental_approval_and_revocation(self):
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp)
            vault = root / "canvas"
            users = root / "users"
            course = vault / "2026-2" / "42-base-de-datos"
            duplicate = users / "cuenta" / "Canvas" / "42-base-de-datos"
            private = root / "privado"
            public = root / "publico"
            manifest = root / "publicados.json"
            command = [
                sys.executable, "-B", str(Path(__file__).with_name("archivo.py")),
                "--vault", str(vault), "--vaults-usuarios", str(users),
                "--privado", str(private), "--publico", str(public), "--manifest", str(manifest),
            ]
            for folder in (course, duplicate):
                write_note(folder / "Curso.md", "curso", "# Base de Datos")
                write_note(folder / "Tareas/7 - Prueba.md", "tarea", "# Prueba\nConsultas SQL", "assignment_id")
            write_note(course / "Archivos/7 - Prueba.md", "archivo", "# Prueba anterior", "file_id")
            write_note(course / "Anuncios/7 - Aviso.md", "anuncio", "# Aviso", "announcement_id")
            attachment = course / "Descargas/7-prueba.pdf"
            attachment.parent.mkdir()
            data = b"%PDF-1.7\nprueba"
            attachment.write_bytes(data)

            def run(entries):
                manifest.write_text(json.dumps(entries), encoding="utf-8")
                subprocess.run(command, check=True, capture_output=True)
                return json.loads((public / "catalogo.json").read_text(encoding="utf-8"))

            self.assertEqual(run([]), [])
            self.assertEqual(run([]), [])
            estado = Estado(private / "archivo-estado.json").cargar()
            self.assertEqual(len(estado.cursos), 1)
            archived = {item: version for item, version in estado.versiones}
            self.assertEqual(set(archived), {"42/tarea/7", "42/archivo/7"})

            approvals = [
                {"clave": key, "version": version, "titulo": "Prueba", "asignatura": "Base de Datos",
                 "tipo": "Prueba", "publicar": "texto" if key == "42/tarea/7" else "adjunto"}
                for key, version in archived.items()
            ]
            write_note(course / "Tareas/7 - Prueba.md", "tarea", "# Prueba nueva", "assignment_id")
            entries = run(approvals)
            self.assertEqual(len(entries), 2)
            self.assertEqual([entry["texto"] for entry in entries if "texto" in entry], ["# Prueba\nConsultas SQL"])
            published = public / "documentos" / (hashlib.sha256(data).hexdigest() + ".pdf")
            self.assertEqual(published.read_bytes(), data)

            self.assertEqual(run([]), [])
            self.assertFalse(published.exists())
            self.assertEqual(len(Estado(private / "archivo-estado.json").cargar().versiones), 3)

    def test_state_migration_recovers_the_sqlite_backup(self):
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp)
            private = root / "privado"
            blobs = private / "objetos"
            blobs.mkdir(parents=True)
            state = private / "archivo-estado.json"

            def blob(text):
                content = text.encode()
                digest = hashlib.sha256(content).hexdigest()
                (blobs / digest).write_bytes(content)
                return digest

            apunte, consigna, reciente = blob("# Apunte"), blob("# Consigna"), blob("# Reciente")
            backup = private / "archivo.sqlite"
            with closing(sqlite3.connect(backup)) as db:
                db.executescript(
                    "CREATE TABLE courses (id TEXT PRIMARY KEY, title TEXT, term TEXT);"
                    "CREATE TABLE course_codes (id TEXT PRIMARY KEY, code TEXT);"
                    "CREATE TABLE files (path TEXT PRIMARY KEY, stamp TEXT, digest TEXT);"
                    "CREATE TABLE versions (item TEXT, version TEXT, course TEXT, title TEXT,"
                    " body TEXT, attachment TEXT, extension TEXT, kind TEXT);"
                    "CREATE TABLE provenance (item TEXT, version TEXT, origin TEXT, linked_assignment INTEGER);"
                    "CREATE TABLE previews (digest TEXT, extension TEXT, revision INTEGER,"
                    " format TEXT, filename TEXT, summary TEXT);"
                )
                db.execute("INSERT INTO courses VALUES ('40', 'MATC8010: Taller', '2025-02-PREGRADO')")
                db.execute("INSERT INTO course_codes VALUES ('40', 'MATC8010')")
                db.execute("INSERT INTO files VALUES ('/aportes/Canvas/40-taller/x.pdf', '12:34', ?)", (apunte,))
                db.executemany("INSERT INTO versions VALUES (?, ?, ?, ?, ?, ?, ?, ?)", [
                    ("40/archivo/1", "v1", "40", "Apunte", apunte, None, "", "archivo"),
                    ("40/tarea/2", "v2", "40", "Consigna", consigna, None, "", "tarea"),
                    # Esta se queda fuera: su cuerpo ya no esta entre los blobs.
                    ("40/archivo/3", "v3", "40", "Perdido", "0" * 64, None, "", "archivo"),
                ])
                db.execute("INSERT INTO provenance VALUES ('40/archivo/1', 'v1', 'archivo_docente', 1)")
                db.execute("INSERT INTO previews VALUES (?, '.pdf', 2, 'pdf', 'vista.pdf', 'resumen')", (apunte,))
                db.commit()

            previous = Estado(state)
            previous.guardar_curso("42", "INFB6065: Bases de Datos", "2026-02-PREGRADO")
            previous.guardar_version("42/archivo/9", "v9", {
                "course": "42", "title": "Reciente", "body": reciente,
                "attachment": None, "extension": "", "kind": "archivo"})
            previous.guardar()

            command = [sys.executable, "-B", str(Path(__file__).with_name("migrar-archivo.py")),
                       "--sqlite", str(backup), "--estado", str(state), "--objetos", str(blobs)]
            dry = subprocess.run([*command, "--dry-run"], check=True, capture_output=True, text=True)
            self.assertIn("--dry-run", dry.stdout)
            self.assertEqual(len(Estado(state).cargar().versiones), 1)

            subprocess.run(command, check=True, capture_output=True)
            migrated = Estado(state).cargar()
            self.assertEqual(migrated.conteos(), (2, 3, 3))
            self.assertEqual(migrated.cursos["40"], {"titulo": "MATC8010: Taller", "semestre": "2025-02-PREGRADO"})
            self.assertEqual(migrated.codigos["40"], "MATC8010")
            self.assertEqual(migrated.huella_archivo("/aportes/Canvas/40-taller/x.pdf", "12:34"), apunte)
            self.assertEqual(migrated.vista(apunte, ".pdf"),
                             {"revision": 2, "formato": "pdf", "nombre": "vista.pdf", "resumen": "resumen"})
            # El historico conserva el orden en que se archivo y lo que dejo el ETL
            # vivo se reencola detras, que es lo que el catalogo espera.
            self.assertEqual([row["item"] for row in migrated.recorrer_versiones()],
                             ["40/archivo/1", "40/tarea/2", "42/archivo/9"])
            self.assertEqual([row["item"] for row in migrated.recorrer_versiones(con_procedencia=True)],
                             ["40/archivo/1"])

            written = state.read_text(encoding="utf-8")
            subprocess.run(command, check=True, capture_output=True)
            self.assertEqual(state.read_text(encoding="utf-8"), written)

    def test_teacher_filter_says_what_it_left_out(self):
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp)
            vault = root / "aportes"
            course = vault / "42-visualizacion"
            course.mkdir(parents=True)
            (course / "Curso.md").write_text(
                "---\ntipo: curso\ncourse_id: 42\nterm: 2026-2\n---\n"
                "<!-- canvas:inicio -->\n# INFB6075: Visualización de Datos\n<!-- canvas:fin -->\n",
                encoding="utf-8",
            )
            objects = vault / ".biblioteca-objetos"
            objects.mkdir()
            content = b"%PDF-1.7\nlamina"
            digest = hashlib.sha256(content).hexdigest()
            (objects / digest).write_bytes(content)
            # Un Material.json como los que escribia el MCP viejo: con digest y sin
            # procedencia. El filtro docente lo descarta; lo que no debe hacer es callarselo.
            (course / "Material.json").write_text(json.dumps([
                {"kind": "archivo", "id": 1, "body": "# Lámina 1", "extension": ".pdf", "digest": digest},
                {"kind": "tarea", "id": 2, "body": "# Entrega 1\nDescribe el procedimiento con ejemplos."},
            ]), encoding="utf-8")
            manifest = root / "publicados.json"
            manifest.write_text("[]", encoding="utf-8")
            result = subprocess.run([
                sys.executable, "-B", str(Path(__file__).with_name("archivo.py")), "--academico",
                "--solo-docentes", "--incluir-archivo-historico", "--vault-aportes", str(vault),
                "--privado", str(root / "privado"), "--publico", str(root / "publico"),
                "--manifest", str(manifest),
            ], check=True, capture_output=True, text=True)
            self.assertIn("Material docente sin archivar en 1 curso(s): 2 sin procedencia docente.",
                          result.stdout)
            self.assertEqual(json.loads((root / "publico" / "catalogo.json").read_text(encoding="utf-8")), [])


if __name__ == "__main__":
    unittest.main()
