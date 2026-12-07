import io
import itertools
import math
import json
import pathlib
import re
import subprocess
import sys
import tempfile
import time
import zipfile
from xml.sax.saxutils import escape

from lxml import etree
import uno
import unohelper
from com.sun.star.task import XInteractionHandler


MAX_FILE = 8 * 1024 * 1024
MAX_PACKAGE = 64 * 1024 * 1024
WORD_NS = "http://schemas.openxmlformats.org/wordprocessingml/2006/main"
WORD_NAMESPACES = {WORD_NS, "http://purl.oclc.org/ooxml/wordprocessingml/main"}
XML_SPACE = "{http://www.w3.org/XML/1998/namespace}space"
STORIES = re.compile(r"word/(document|header[0-9]+|footer[0-9]+|footnotes|endnotes)\.xml")
OLE = bytes.fromhex("d0cf11e0a1b11ae1")


class Problem(Exception):
    pass


def send(result, files=()):
    result["lengths"] = [path.stat().st_size for path in files]
    sys.stdout.buffer.write(json.dumps(result, ensure_ascii=False, separators=(",", ":")).encode() + b"\n")
    for path in files:
        with path.open("rb") as stream:
            while data := stream.read(65536):
                sys.stdout.buffer.write(data)
    sys.stdout.buffer.flush()


def validate_package(path):
    with zipfile.ZipFile(path) as archive:
        entries = archive.infolist()
        names = {entry.filename for entry in entries}
        if len(entries) != len(names) or not {"[Content_Types].xml", "word/document.xml"} <= names:
            raise Problem("invalid")
        if sum(entry.file_size for entry in entries) > MAX_PACKAGE:
            raise Problem("package_limit")
        count = 0
        for entry in entries:
            name = pathlib.PurePosixPath(entry.filename)
            if name.is_absolute() or ".." in name.parts or "\\" in entry.filename:
                raise Problem("invalid")
            if entry.flag_bits & 1:
                raise Problem("protected")
            with archive.open(entry) as stream:
                while data := stream.read(65536):
                    count += len(data)
                    if count > MAX_PACKAGE:
                        raise Problem("package_limit")
        settings = "word/settings.xml"
        if settings in names:
            root = parse_xml(archive.read(settings))
            uri = etree.QName(root).namespace
            if uri not in WORD_NAMESPACES:
                raise Problem("invalid")
            namespace = "{" + uri + "}"
            protection = root.find(namespace + "documentProtection")
            if protection is not None and protection.get(namespace + "enforcement") in ("1", "true", "on"):
                raise Problem("protected")
        root = parse_xml(archive.read("word/document.xml"))
        if etree.QName(root).localname != "document" or etree.QName(root).namespace not in WORD_NAMESPACES:
            raise Problem("invalid")


def parse_xml(value):
    root = etree.fromstring(
        value,
        parser=etree.XMLParser(resolve_entities=False, no_network=True, collect_ids=False),
    )
    if root.getroottree().docinfo.doctype:
        raise Problem("invalid")
    return root


def text_to_word(source, output):
    data = source.read_bytes()
    encoding = "utf-16" if data.startswith((b"\xff\xfe", b"\xfe\xff")) else "utf-8-sig"
    value = data.decode(encoding)
    if re.search(r"[\x00-\x08\x0b\x0c\x0e-\x1f\ufffe\uffff]", value):
        raise Problem("invalid")
    write_word(output, (("paragraph", line.removesuffix("\n")) for line in io.StringIO(value, newline=None)))


def write_word(output, blocks, headings=False):
    style_type = ('<Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/>' if headings else '')
    content_types = (
        '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">'
        '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>'
        '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>'
        f'{style_type}</Types>'
    )
    relations = (
        '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
        '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>'
        '</Relationships>'
    )
    with zipfile.ZipFile(output, "w", zipfile.ZIP_DEFLATED) as archive:
        archive.writestr("[Content_Types].xml", content_types)
        archive.writestr("_rels/.rels", relations)
        if headings:
            archive.writestr("word/_rels/document.xml.rels", relations.replace('Target="word/document.xml"', 'Target="styles.xml"').replace('relationships/officeDocument"', 'relationships/styles"'))
            archive.writestr("word/styles.xml", f'<w:styles xmlns:w="{WORD_NS}"><w:style w:type="paragraph" w:styleId="Heading1"><w:name w:val="heading 1"/><w:pPr><w:keepNext/><w:outlineLvl w:val="0"/></w:pPr><w:rPr><w:b/><w:sz w:val="32"/></w:rPr></w:style></w:styles>')
        with archive.open("word/document.xml", "w") as stream:
            stream.write(f'<w:document xmlns:w="{WORD_NS}"><w:body>'.encode())
            expanded = 0
            for kind, text in blocks:
                style = '<w:pPr><w:pStyle w:val="Heading1"/></w:pPr>' if kind == "heading" else ""
                runs = '<w:tab/>'.join(
                    f'<w:t xml:space="preserve">{escape(item)}</w:t>' for item in text.split("\t")
                )
                paragraph = f"<w:p>{style}<w:r>{runs}</w:r></w:p>".encode()
                expanded += len(paragraph)
                if expanded > MAX_PACKAGE - 4096:
                    raise Problem("package_limit")
                stream.write(paragraph)
            stream.write(
                b'<w:sectPr><w:pgSz w:w="11906" w:h="16838"/>'
                b'<w:pgMar w:top="1134" w:right="1134" w:bottom="1134" w:left="1134"/>'
                b'</w:sectPr></w:body></w:document>'
            )


class RejectInteractions(unohelper.Base, XInteractionHandler):
    def __init__(self):
        self.locked = False

    def handle(self, interaction):
        self.locked |= "password" in type(interaction.getRequest()).__name__.lower()
        abort_type = uno.getTypeByName("com.sun.star.task.XInteractionAbort")
        for continuation in interaction.getContinuations():
            abort = continuation.queryInterface(abort_type)
            if abort:
                abort.select()
                return


def properties(**values):
    result = []
    for name, value in values.items():
        item = uno.createUnoStruct("com.sun.star.beans.PropertyValue")
        item.Name, item.Value = name, value
        result.append(item)
    return tuple(result)


def writer_convert(source, output, profile, pdf=False):
    address = "pipe,name=awesome_bot_writer_" + profile.name + ";urp;StarOffice.ComponentContext"
    process = subprocess.Popen(
        [
            "soffice", "-env:UserInstallation=" + profile.as_uri(),
            "--headless", "--norestore", "--nodefault", "--nofirststartwizard",
            "--accept=" + address,
        ],
        stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
    )
    try:
        local = uno.getComponentContext()
        resolver = local.ServiceManager.createInstanceWithContext(
            "com.sun.star.bridge.UnoUrlResolver", local
        )
        context = None
        for _ in range(200):
            try:
                context = resolver.resolve("uno:" + address)
                break
            except Exception:
                if process.poll() is not None:
                    break
                time.sleep(0.05)
        if context is None:
            raise Problem("unavailable")
        desktop = context.ServiceManager.createInstanceWithContext("com.sun.star.frame.Desktop", context)
        handler = RejectInteractions()
        try:
            document = desktop.loadComponentFromURL(
                source.as_uri(), "_blank", 0,
                properties(
                    Hidden=True, ReadOnly=True, Silent=True, InteractionHandler=handler,
                    MacroExecutionMode=uno.getConstantByName("com.sun.star.document.MacroExecMode.NEVER_EXECUTE"),
                    UpdateDocMode=uno.getConstantByName("com.sun.star.document.UpdateDocMode.NO_UPDATE"),
                ),
            )
        except Exception:
            if handler.locked:
                raise Problem("protected")
            raise
        if document is None:
            raise Problem("protected" if handler.locked else "invalid")
        try:
            document.storeToURL(
                output.as_uri(),
                properties(FilterName="writer_pdf_Export" if pdf else "Office Open XML Text"),
            )
        finally:
            try:
                document.close(True)
            except Exception:
                pass
        try:
            desktop.terminate()
        except Exception:
            # Мост UNO может закрыться прежде, чем Writer вернёт ответ о завершении.
            pass
    finally:
        if process.poll() is None:
            process.terminate()
            try:
                process.wait(2)
            except subprocess.TimeoutExpired:
                process.kill()
                process.wait()


def convert_with_writer(source, output, profile, pdf=False):
    for isolated_profile in (profile, profile.with_name(profile.name + "-retry")):
        try:
            writer_convert(source, output, isolated_profile, pdf)
            return
        except Problem as error:
            if str(error) != "unavailable":
                raise
        except Exception:
            pass
        output.unlink(missing_ok=True)
    raise Problem("unavailable")


def paragraph_nodes(paragraph, namespace):
    for node in paragraph.iter(namespace + "t", namespace + "tab", namespace + "br", namespace + "cr"):
        if next(node.iterancestors(namespace + "p"), None) is paragraph:
            yield node


def node_text(node):
    if etree.QName(node).localname == "t":
        return node.text or ""
    return "\t" if etree.QName(node).localname == "tab" else "\n"


def document_blocks(archive):
    names = sorted(name for name in archive.namelist() if STORIES.fullmatch(name))
    names.remove("word/document.xml")
    names.insert(0, "word/document.xml")
    number = 0
    for name in names:
        root = parse_xml(archive.read(name))
        uri = etree.QName(root).namespace
        if uri not in WORD_NAMESPACES:
            raise Problem("invalid")
        namespace = "{" + uri + "}"
        heading = ""
        for paragraph in root.iter(namespace + "p"):
            nodes = list(paragraph_nodes(paragraph, namespace))
            text = "".join(map(node_text, nodes))
            if not text.strip():
                continue
            number += 1
            style = paragraph.find("./" + namespace + "pPr/" + namespace + "pStyle")
            if style is not None and re.search(r"heading|заголовок", style.get(namespace + "val", ""), re.I):
                heading = text[:160]
            row = next(paragraph.iterancestors(namespace + "tr"), None)
            location = heading or name
            if row is not None:
                cells = row.findall(namespace + "tc")
                cell = next(paragraph.iterancestors(namespace + "tc"), None)
                if cell in cells:
                    labels = ["".join(item.text or "" for item in c.iter(namespace + "t"))[:100] for c in cells[:12]]
                    location += f". Строка таблицы: {' | '.join(labels)}. Ячейка {cells.index(cell) + 1}"
            yield number, location, text, nodes, name, root


def apply_edits(source, output, edits):
    requested = {}
    for edit in edits:
        requested.setdefault(edit["block"], []).append(edit)
    changed = {}
    with zipfile.ZipFile(source) as archive:
        for number, _, text, nodes, name, root in document_blocks(archive):
            if number not in requested:
                continue
            spans = []
            for edit in requested.pop(number):
                before, after = edit["before"], edit["after"]
                if not before or not isinstance(after, str) or re.search(r"[\x00-\x1f]", after):
                    raise Problem("ambiguous")
                start = text.find(before)
                if start < 0 or text.find(before, start + 1) >= 0:
                    raise Problem("ambiguous")
                spans.append((start, start + len(before), after))
            spans.sort(reverse=True)
            for i, (start, end, after) in enumerate(spans):
                if i and end > spans[i - 1][0]:
                    raise Problem("ambiguous")
                offset = 0
                for node in nodes:
                    value = node_text(node)
                    following = offset + len(value)
                    if offset < end and following > start:
                        if etree.QName(node).localname != "t":
                            raise Problem("ambiguous")
                        left = max(start - offset, 0)
                        right = min(end - offset, len(value))
                        count = len(after) if following >= end else right - left
                        node.text = value[:left] + after[:count] + value[right:]
                        node.set(XML_SPACE, "preserve")
                        after = after[count:]
                    offset = following
                    if offset >= end:
                        break
            changed[name] = root
        if requested:
            raise Problem("ambiguous")
        with zipfile.ZipFile(output, "w", zipfile.ZIP_DEFLATED) as result:
            for name in archive.namelist():
                result.writestr(
                    name,
                    etree.tostring(changed[name], encoding="UTF-8") if name in changed else archive.read(name),
                )


def valid_file(path, fmt):
    if not path.exists() or path.stat().st_size == 0:
        raise Problem("invalid")
    if path.stat().st_size > MAX_FILE:
        raise Problem("file_limit")
    if fmt == "docx":
        validate_package(path)
    else:
        with path.open("rb") as stream:
            if stream.read(5) != b"%PDF-":
                raise Problem("invalid")
            stream.seek(max(0, path.stat().st_size - 128))
            if not stream.read().rstrip().endswith(b"%%EOF"):
                raise Problem("invalid")


SHEET_NS = "http://schemas.openxmlformats.org/spreadsheetml/2006/main"
OFFICE_REL = "http://schemas.openxmlformats.org/officeDocument/2006/relationships"
PACKAGE_REL = "http://schemas.openxmlformats.org/package/2006/relationships"


def column_name(index):
    name = ""
    while index:
        index, digit = divmod(index - 1, 26)
        name = chr(65 + digit) + name
    return name


def write_workbook(directory, data):
    headers, rows = data["headers"], data["rows"]
    if not isinstance(headers, list) or not 1 <= len(headers) <= 16384 or not all(isinstance(h, str) for h in headers):
        raise Problem("invalid")
    if not isinstance(rows, list) or len(rows) >= 1048576:
        raise Problem("invalid")
    path = directory / "created.xlsx"
    with zipfile.ZipFile(path, "w", zipfile.ZIP_DEFLATED) as archive:
        archive.writestr("[Content_Types].xml",
            '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">'
            '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>'
            '<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>'
            '<Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/></Types>')
        archive.writestr("_rels/.rels", f'<Relationships xmlns="{PACKAGE_REL}"><Relationship Id="r1" Type="{OFFICE_REL}/officeDocument" Target="xl/workbook.xml"/></Relationships>')
        archive.writestr("xl/workbook.xml", f'<workbook xmlns="{SHEET_NS}" xmlns:r="{OFFICE_REL}"><sheets><sheet name="Лист 1" sheetId="1" r:id="r1"/></sheets></workbook>')
        archive.writestr("xl/_rels/workbook.xml.rels", f'<Relationships xmlns="{PACKAGE_REL}"><Relationship Id="r1" Type="{OFFICE_REL}/worksheet" Target="worksheets/sheet1.xml"/></Relationships>')
        with archive.open("xl/worksheets/sheet1.xml", "w") as sheet:
            sheet.write(f'<worksheet xmlns="{SHEET_NS}"><sheetData>'.encode())
            expanded = 0
            for number, values in enumerate(itertools.chain([headers], rows), 1):
                if not isinstance(values, list) or len(values) != len(headers):
                    raise Problem("invalid")
                row = etree.Element("row", r=str(number))
                for index, value in enumerate(values, 1):
                    if value is None:
                        continue
                    cell = etree.SubElement(row, "c", r=column_name(index) + str(number))
                    if isinstance(value, str):
                        if len(value) > 32767:
                            raise Problem("file_limit")
                        cell.set("t", "inlineStr")
                        text = etree.SubElement(etree.SubElement(cell, "is"), "t")
                        text.set(XML_SPACE, "preserve")
                        text.text = value
                    elif isinstance(value, bool):
                        cell.set("t", "b")
                        etree.SubElement(cell, "v").text = "1" if value else "0"
                    elif isinstance(value, (int, float)) and math.isfinite(value):
                        etree.SubElement(cell, "v").text = str(value)
                    else:
                        raise Problem("invalid")
                encoded = etree.tostring(row, encoding="utf-8")
                expanded += len(encoded)
                if expanded > MAX_PACKAGE - 4096:
                    raise Problem("package_limit")
                sheet.write(encoded)
            sheet.write(b"</sheetData></worksheet>")
    if path.stat().st_size > MAX_FILE:
        raise Problem("file_limit")
    send({"kind": "converted", "formats": ["xlsx"], "errors": {}}, [path])


def create_document(directory, fmt, data):
    if fmt == "xlsx":
        return write_workbook(directory, json.loads(data))
    if fmt not in ("docx", "pdf"):
        raise Problem("unsupported")
    content = json.loads(data)
    if not isinstance(content, dict) or not isinstance(content.get("blocks"), list) or not content["blocks"]:
        raise Problem("invalid")

    def paragraphs():
        for block in content["blocks"]:
            if not isinstance(block, dict) or block.get("kind") not in ("heading", "paragraph") or not isinstance(block.get("text"), str):
                raise Problem("invalid")
            for line in block["text"].replace("\r\n", "\n").replace("\r", "\n").split("\n"):
                yield block["kind"], line

    path = directory / "created.docx"
    write_word(path, paragraphs(), headings=True)
    validate_package(path)
    if fmt == "pdf":
        pdf = directory / "created.pdf"
        convert_with_writer(path, pdf, directory / "export-profile", pdf=True)
        path = pdf
    valid_file(path, fmt)
    send({"kind": "converted", "formats": [fmt], "errors": {}}, [path])


def run(directory):
    stream = sys.stdin.buffer
    header = json.loads(stream.readline(MAX_PACKAGE + 1))
    if "create" in header:
        data = stream.read(MAX_FILE + 1)
        if len(data) > MAX_FILE:
            raise Problem("file_limit")
        return create_document(directory, header["create"], data)
    extension = header["extension"]
    if extension not in ("doc", "docx", "txt"):
        raise Problem("unsupported")
    input_limit = MAX_PACKAGE if "edits" in header and extension == "docx" else MAX_FILE
    data = stream.read(input_limit + 1)
    if not data:
        raise Problem("invalid")
    if len(data) > input_limit:
        raise Problem("file_limit")
    source = directory / ("source." + extension)
    source.write_bytes(data)
    if extension == "docx":
        if data.startswith(OLE):
            raise Problem("protected")
        validate_package(source)
        working = source
    else:
        working = directory / "working.docx"
        if extension == "txt":
            text_to_word(source, working)
        else:
            if not data.startswith(OLE):
                raise Problem("invalid")
            convert_with_writer(source, working, directory / "import-profile")
        validate_package(working)
    if header.get("inspect"):
        if working.stat().st_size > MAX_PACKAGE:
            raise Problem("package_limit")
        with zipfile.ZipFile(working) as archive:
            blocks = [
                {"id": number, "location": location, "text": text}
                for number, location, text, *_ in document_blocks(archive)
            ]
        return send({"kind": "inspected", "blocks": blocks}, [working])
    if header.get("edits"):
        edited = directory / "edited.docx"
        apply_edits(working, edited, header["edits"])
        working = edited
        validate_package(working)
    ready, formats, errors = [], [], {}
    pair = header["formats"] == ["docx", "pdf"]
    for fmt in header["formats"]:
        try:
            if fmt == "docx":
                path = working
            elif fmt == "pdf":
                path = directory / "result.pdf"
                convert_with_writer(working, path, directory / "export-profile", pdf=True)
            else:
                raise Problem("unsupported")
            valid_file(path, fmt)
            if pair and fmt == "docx":
                send({"kind": "prepared_word"}, [path])
            else:
                formats.append(fmt)
                ready.append(path)
        except Problem as error:
            errors[fmt] = str(error)
        except Exception:
            errors[fmt] = "unavailable"
    send({"kind": "converted", "formats": formats, "errors": errors}, ready)


try:
    with tempfile.TemporaryDirectory() as folder:
        run(pathlib.Path(folder))
except Problem as error:
    send({"kind": str(error)})
except (UnicodeError, ValueError, zipfile.BadZipFile, etree.XMLSyntaxError):
    send({"kind": "invalid"})
except Exception:
    send({"kind": "unavailable"})
