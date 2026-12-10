import csv
import io
import json
import re
import subprocess
import zipfile
from xml.etree import ElementTree


TEXT = {".txt", ".md", ".sql", ".py", ".r", ".java", ".c", ".cpp", ".js", ".m", ".tex", ".ipynb"}
IMAGES = {".png", ".jpeg", ".jpg", ".webp"}
FORMATS = TEXT | IMAGES | {
    ".pdf", ".docx", ".xls", ".xlsx", ".xlsm", ".pptx", ".csv", ".tsv", ".mp4", ".webm",
}
MAX_TEXT = 500_000


def tag(element):
    return element.tag.rsplit("}", 1)[-1]


def read_xml(book, name):
    if book.getinfo(name).file_size > 20_000_000:
        raise ValueError("Documento XML demasiado grande")
    return ElementTree.fromstring(book.read(name))


def xml_text(element):
    return "".join(item.text or "" for item in element.iter() if tag(item) == "t")


def spreadsheet(book):
    shared = []
    if "xl/sharedStrings.xml" in book.namelist():
        shared = [xml_text(item) for item in read_xml(book, "xl/sharedStrings.xml")]
    workbook = read_xml(book, "xl/workbook.xml")
    links = {el.get("Id"): el.get("Target", "") for el in read_xml(book, "xl/_rels/workbook.xml.rels")}
    sheets = []
    for sheet in (el for el in workbook.iter() if tag(el) == "sheet"):
        if sheet.get("state", "visible") != "visible":
            continue
        ident = next((value for key, value in sheet.attrib.items() if key.endswith("}id")), None)
        target = links.get(ident, "")
        name = target.removeprefix("/") if target.startswith("/") else "xl/" + target
        if name not in book.namelist() or not name.startswith("xl/worksheets/"):
            continue
        rows = []
        for row in (el for el in read_xml(book, name).iter() if tag(el) == "row"):
            cells = {}
            for cell in (el for el in row if tag(el) == "c"):
                column = re.match(r"[A-Z]+", cell.get("r", ""))
                if not column:
                    continue
                index = 0
                for letter in column.group():
                    index = index * 26 + ord(letter) - ord("A") + 1
                if index > 80:
                    continue
                val = next((el.text for el in cell if tag(el) == "v"), None)
                if cell.get("t") == "s" and val is not None:
                    val = shared[int(val)]
                cells[index] = str(val if val is not None else xml_text(cell))[:2000]
            if cells:
                rows.append([cells.get(i, "") for i in range(1, max(cells) + 1)])
            if len(rows) == 1000:
                break
        sheets.append({"nombre": sheet.get("name", "Hoja"), "filas": rows})
        if len(sheets) == 20:
            break
    return sheets


def scan_pdf(path):
    if not path.read_bytes().startswith(b"%PDF-"):
        raise ValueError("Archivo sin firma PDF")
    result = subprocess.run(["pdftotext", "-q", "-layout", str(path), "-"], capture_output=True, timeout=20)
    if result.returncode:
        raise ValueError("PDF sin texto verificable")
    return result.stdout[:3_000_000].decode("utf-8", errors="replace")


def legacy_spreadsheet(path):
    import xlrd

    try:
        book = xlrd.open_workbook(file_contents=path.read_bytes(), on_demand=True)
        sheets = [
            {
                "nombre": sheet.name,
                "filas": [[str(cell)[:2000] for cell in sheet.row_values(i, end_colx=80)]
                          for i in range(min(sheet.nrows, 1000))],
            }
            for i in range(min(book.nsheets, 20))
            if (sheet := book.sheet_by_index(i)).visibility == 0
        ]
    except xlrd.XLRDError as error:
        raise ValueError("Archivo .xls inválido") from error
    return sheets


def table_preview(sheets):
    if not sheets:
        raise ValueError("No hay hojas visibles")
    text = "\n".join("\t".join(row) for sheet in sheets for row in sheet["filas"])
    return "tabla", ".json", json.dumps(sheets, ensure_ascii=False).encode(), text


def decode_text(data):
    if data.startswith((b"\xff\xfe", b"\xfe\xff")):
        return data.decode("utf-16")
    if b"\0" in data:
        raise ValueError("Archivo de texto con contenido binario")
    try:
        return data.decode("utf-8-sig")
    except UnicodeDecodeError:
        return data.decode("cp1252", errors="replace")


def preview(path, extension):
    if extension == ".pdf":
        return "pdf", extension, path.read_bytes(), scan_pdf(path)
    if extension in IMAGES | {".mp4", ".webm"}:
        return ("imagen" if extension in IMAGES else "video"), extension, path.read_bytes(), ""
    if extension == ".xls":
        return table_preview(legacy_spreadsheet(path))
    if extension in {".docx", ".pptx", ".xlsx", ".xlsm"}:
        with zipfile.ZipFile(path) as book:
            if extension in {".xlsx", ".xlsm"}:
                return table_preview(spreadsheet(book))
            if extension == ".docx":
                roots = [read_xml(book, "word/document.xml")]
            else:
                slides = sorted(
                    (name for name in book.namelist() if re.fullmatch(r"ppt/slides/slide\d+\.xml", name)),
                    key=lambda name: int(re.search(r"(\d+)\.xml", name)[1]),
                )
                roots = [read_xml(book, name) for name in slides]
            text = "\n\n".join(
                "\n".join(xml_text(item) for item in root.iter() if tag(item) == "p") for root in roots
            ).strip()
            return "texto", ".txt", text[:MAX_TEXT].encode(), text
    text = decode_text(path.read_bytes())
    if extension == ".ipynb":
        cells = json.loads(text)["cells"]
        text = "\n\n".join("".join(cell.get("source", ())) for cell in cells)
    if extension in {".csv", ".tsv"}:
        delimiter = "\t" if extension == ".tsv" else ","
        if extension == ".csv":
            try:
                delimiter = csv.Sniffer().sniff(text[:8192], delimiters=",;\t").delimiter
            except csv.Error:
                pass
        try:
            rows = [row[:80] for _, row in zip(range(1000), csv.reader(io.StringIO(text), delimiter=delimiter))]
        except csv.Error as error:
            raise ValueError("Planilla de texto inválida") from error
        return table_preview([{"nombre": "Datos", "filas": rows}])
    return "texto", ".txt", text[:MAX_TEXT].encode(), text
