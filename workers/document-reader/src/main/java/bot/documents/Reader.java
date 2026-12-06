package bot.documents;

import com.fasterxml.jackson.databind.ObjectMapper;
import java.io.ByteArrayInputStream;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.StringWriter;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.Base64;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.zip.ZipEntry;
import java.util.zip.ZipInputStream;
import javax.imageio.ImageIO;
import org.apache.pdfbox.Loader;
import org.apache.pdfbox.pdmodel.PDPage;
import org.apache.pdfbox.pdmodel.graphics.image.PDImageXObject;
import org.apache.pdfbox.pdmodel.encryption.InvalidPasswordException;
import org.apache.pdfbox.text.PDFTextStripper;
import org.apache.poi.EncryptedDocumentException;
import org.apache.poi.hwpf.HWPFDocument;
import org.apache.poi.hwpf.usermodel.Table;
import org.apache.poi.openxml4j.util.ZipSecureFile;
import org.apache.poi.poifs.filesystem.FileMagic;
import org.apache.poi.poifs.filesystem.POIFSFileSystem;
import org.apache.poi.sl.usermodel.PictureShape;
import org.apache.poi.sl.usermodel.Shape;
import org.apache.poi.sl.usermodel.ShapeContainer;
import org.apache.poi.sl.usermodel.SlideShowFactory;
import org.apache.poi.sl.usermodel.TableShape;
import org.apache.poi.sl.usermodel.TextShape;
import org.apache.poi.ss.usermodel.CellType;
import org.apache.poi.ss.usermodel.DataFormatter;
import org.apache.poi.ss.usermodel.WorkbookFactory;
import org.apache.poi.xssf.usermodel.XSSFCell;
import org.apache.poi.xwpf.usermodel.XWPFDocument;
import org.apache.poi.xwpf.usermodel.XWPFParagraph;
import org.apache.poi.xwpf.usermodel.XWPFTable;

public final class Reader {
    private static final int MAX_FILE = 8 * 1024 * 1024;
    private static final int MAX_EXPANDED = 64 * 1024 * 1024;
    private static final int MAX_CHARACTERS = 1_000_000;
    private static final int MAX_IMAGES = 5 * 1024 * 1024;
    private static final int CHUNK = 700;

    public record Part(String location, String text) {}
    public record Picture(String location, String mediaType, String base64) {}
    private static final class Limit extends IOException {}

    private final List<Part> parts = new ArrayList<>();
    private final Set<String> skipped = new LinkedHashSet<>();
    private final List<Picture> images = new ArrayList<>();
    private int characters;
    private int imageBytes;

    public static void main(String[] args) throws IOException {
        Object result;
        try {
            byte[] bytes = System.in.readNBytes(MAX_FILE + 1);
            if (bytes.length > MAX_FILE) throw new Limit();
            result = new Reader().read(bytes);
        } catch (Limit e) {
            result = Map.of("kind", "limit");
        } catch (InvalidPasswordException | EncryptedDocumentException e) {
            result = Map.of("kind", "protected");
        } catch (Exception e) {
            result = Map.of("kind", "invalid");
        }
        new ObjectMapper().writeValue(System.out, result);
    }

    private Object read(byte[] bytes) throws IOException {
        String header = new String(bytes, 0, Math.min(bytes.length, 5), StandardCharsets.US_ASCII);
        if (header.equals("%PDF-")) {
            pdf(bytes);
        } else {
            FileMagic magic = FileMagic.valueOf(bytes);
            if (magic == FileMagic.OOXML) {
                Set<String> names = zipEntries(bytes);
                ZipSecureFile.setMaxEntrySize(MAX_EXPANDED);
                if (names.contains("word/document.xml")) word(bytes);
                else if (names.contains("xl/workbook.xml")) sheets(bytes);
                else if (names.contains("ppt/presentation.xml")) slides(bytes);
                else return Map.of("kind", "unsupported");
            } else if (magic == FileMagic.OLE2) {
                try (var container = new POIFSFileSystem(new ByteArrayInputStream(bytes))) {
                    var root = container.getRoot();
                    if (root.hasEntry("EncryptedPackage")) return Map.of("kind", "protected");
                    if (root.hasEntry("WordDocument")) oldWord(container);
                    else if (root.hasEntry("Workbook") || root.hasEntry("Book")) sheets(bytes);
                    else if (root.hasEntry("PowerPoint Document")) slides(bytes);
                    else return Map.of("kind", "unsupported");
                }
            } else {
                return Map.of("kind", "unsupported");
            }
        }
        return Map.of("kind", "read", "parts", parts, "images", images, "skipped", skipped);
    }

    private static Set<String> zipEntries(byte[] bytes) throws IOException {
        var names = new LinkedHashSet<String>();
        int size = 0;
        int entries = 0;
        byte[] block = new byte[8192];
        try (var input = new ZipInputStream(new ByteArrayInputStream(bytes))) {
            ZipEntry entry;
            while ((entry = input.getNextEntry()) != null) {
                if (++entries > 3000) throw new Limit();
                names.add(entry.getName());
                int chunk;
                while ((chunk = input.read(block)) != -1) {
                    size += chunk;
                    if (size > MAX_EXPANDED) throw new Limit();
                }
            }
        }
        return names;
    }

    private void put(String location, String value) {
        String text = value.replace("\u0000", "").strip();
        if (text.isEmpty()) return;
        int remaining = MAX_CHARACTERS - characters;
        if (text.length() > remaining) {
            text = text.substring(0, remaining);
            if (skipped.size() < 2000) skipped.add(location + " — предел объёма");
        }
        for (int i = 0; i < text.length();) {
            int end = Math.min(i + CHUNK, text.length());
            if (end < text.length() && Character.isLowSurrogate(text.charAt(end))) end--;
            parts.add(new Part(location, text.substring(i, end)));
            i = end;
        }
        characters += text.length();
    }

    private void image(String location, byte[] bytes) {
        if (images.size() >= 24 || bytes.length < 8 || bytes.length > 2 * 1024 * 1024 ||
            imageBytes + bytes.length > MAX_IMAGES) return;
        String type = null;
        if ((bytes[0] & 255) == 255 && (bytes[1] & 255) == 216) type = "image/jpeg";
        else if ((bytes[0] & 255) == 137 && bytes[1] == 'P' && bytes[2] == 'N' && bytes[3] == 'G') type = "image/png";
        if (type == null) return;
        images.add(new Picture(location, type, Base64.getEncoder().encodeToString(bytes)));
        imageBytes += bytes.length;
    }

    private void paragraph(String location, XWPFParagraph p) {
        put(location, p.getText());
        for (var run : p.getRuns())
            for (var picture : run.getEmbeddedPictures())
                image(location, picture.getPictureData().getData());
    }

    private void word(byte[] bytes) throws IOException {
        try (var document = new XWPFDocument(new ByteArrayInputStream(bytes))) {
            int block = 0;
            for (var element : document.getBodyElements()) {
                String location = "Блок " + ++block;
                if (element instanceof XWPFParagraph p) paragraph(location, p);
                if (element instanceof XWPFTable table) {
                    int row = 0;
                    for (var cells : table.getRows()) {
                        int column = 0;
                        for (var cell : cells.getTableCells()) {
                            String place = location + ", таблица, строка " + (row + 1) + ", столбец " + ++column;
                            for (var p : cell.getParagraphs()) paragraph(place, p);
                        }
                        row++;
                    }
                }
            }
        }
    }

    private void oldWord(POIFSFileSystem container) throws IOException {
        try (var document = new HWPFDocument(container)) {
            var range = document.getRange();
            int tableEnd = -1;
            for (int i = 0; i < range.numParagraphs(); i++) {
                var paragraph = range.getParagraph(i);
                if (paragraph.getStartOffset() < tableEnd) continue;
                if (!paragraph.isInTable()) {
                    put("Абзац " + (i + 1), paragraph.text());
                    continue;
                }
                Table table = range.getTable(paragraph);
                tableEnd = table.getEndOffset();
                for (int row = 0; row < table.numRows(); row++) {
                    var cells = table.getRow(row);
                    for (int column = 0; column < cells.numCells(); column++)
                        put("Таблица у абзаца " + (i + 1) + ", строка " + (row + 1) +
                            ", столбец " + (column + 1), cells.getCell(column).text().replace("\u0007", ""));
                }
            }
            int number = 0;
            for (var picture : document.getPicturesTable().getAllPictures())
                image("Рисунок " + ++number, picture.getContent());
        }
    }

    private void sheets(byte[] bytes) throws IOException {
        var formatter = new DataFormatter();
        formatter.setUseCachedValuesForFormulaCells(true);
        try (var document = WorkbookFactory.create(new ByteArrayInputStream(bytes))) {
            for (var sheet : document) {
                String location = "Лист «" + sheet.getSheetName() + "»";
                for (var row : sheet) {
                    var cells = new ArrayList<String>();
                    for (var cell : row) {
                        String formatted = cell.getCellType() == CellType.FORMULA && cell instanceof XSSFCell xlsx &&
                            xlsx.getRawValue() == null ? "[нет сохранённого значения]" : formatter.formatCellValue(cell);
                        if (!formatted.isBlank()) cells.add(cell.getAddress().formatAsString() + " = " + formatted);
                    }
                    put(location + ", строка " + (row.getRowNum() + 1), String.join(" | ", cells));
                }
                int number = 0;
                var drawing = sheet.getDrawingPatriarch();
                if (drawing != null) {
                    for (var shape : drawing)
                        if (shape instanceof org.apache.poi.ss.usermodel.Picture picture)
                            image(location + ", рисунок " + ++number, picture.getPictureData().getData());
                }
            }
        }
    }

    private void slides(byte[] bytes) throws IOException {
        try (var document = SlideShowFactory.create(new ByteArrayInputStream(bytes))) {
            int number = 0;
            for (var slide : document.getSlides()) {
                String location = "Слайд " + ++number;
                for (var shape : slide.getShapes()) slideShape(location, shape);
            }
        }
    }

    private void slideShape(String location, Shape<?, ?> shape) {
        if (shape instanceof TableShape<?, ?> table) {
            for (int row = 0; row < table.getNumberOfRows(); row++) {
                var cells = new ArrayList<String>();
                for (int column = 0; column < table.getNumberOfColumns(); column++) {
                    var cell = table.getCell(row, column);
                    if (cell != null) cells.add("Столбец " + (column + 1) + ": " + cell.getText());
                }
                put(location + ", строка " + (row + 1), String.join(" | ", cells));
            }
        } else if (shape instanceof TextShape<?, ?> text) {
            put(location, text.getText());
        } else if (shape instanceof PictureShape<?, ?> picture) {
            image(location, picture.getPictureData().getData());
        } else if (shape instanceof ShapeContainer<?, ?> group) {
            for (var nested : group.getShapes()) slideShape(location, nested);
        }
    }

    private void pdf(byte[] bytes) throws IOException {
        try (var document = Loader.loadPDF(bytes)) {
            if (document.getNumberOfPages() > 2000) throw new Limit();
            StringWriter pageText = new StringWriter();
            Set<Integer> textPages = new LinkedHashSet<>();
            PDFTextStripper stripper = new PDFTextStripper() {
                @Override protected void startPage(PDPage page) throws IOException {
                    pageText.getBuffer().setLength(0);
                    super.startPage(page);
                }
                @Override protected void endPage(PDPage page) throws IOException {
                    super.endPage(page);
                    if (!pageText.toString().isBlank()) {
                        int number = getCurrentPageNo();
                        textPages.add(number);
                        put("Страница " + number, pageText.toString());
                    }
                }
            };
            stripper.writeText(document, pageText);
            int number = 0;
            for (var page : document.getPages()) {
                String location = "Страница " + ++number;
                if (!textPages.contains(number)) skipped.add(location + " — текст не извлечён");
                var resources = page.getResources();
                if (resources == null || images.size() >= 24 || imageBytes >= MAX_IMAGES) continue;
                for (var name : resources.getXObjectNames()) {
                    if (resources.getXObject(name) instanceof PDImageXObject picture &&
                        picture.getWidth() <= 2048 && picture.getHeight() <= 2048) {
                        var result = new ByteArrayOutputStream();
                        ImageIO.write(picture.getImage(), "png", result);
                        image(location, result.toByteArray());
                    }
                }
            }
        }
    }
}
