export type CatalogRow = Record<string, string>;
const headerAliases: Record<string, string> = {
  manufacturer: "manufacturer",
  brand: "manufacturer",
  производитель: "manufacturer",
  бренд: "manufacturer",
  model: "model",
  модель: "model",
  полнаямодель: "model",
  aliases: "aliases",
  альтернативныеобозначения: "aliases",
  алиасы: "aliases",
  devicetype: "deviceType",
  типустройства: "deviceType",
  technology: "technology",
  технология: "technology",
  технологияпечати: "technology",
  colormode: "colorMode",
  цветность: "colorMode",
  printformat: "printFormat",
  формат: "printFormat",
  форматпечати: "printFormat",
  name: "name",
  название: "name",
  названиекартриджа: "name",
  articlenumber: "articleNumber",
  article: "articleNumber",
  артикул: "articleNumber",
  type: "type",
  тип: "type",
  типкартриджа: "type",
  color: "color",
  цвет: "color",
  yieldpages: "yieldPages",
  ресурс: "yieldPages",
  ресурспечати: "yieldPages",
  sourceurl: "sourceUrl",
  источник: "sourceUrl",
  ссылкаисточник: "sourceUrl",
  verifiedat: "verifiedAt",
  датапроверки: "verifiedAt",
  compatibilitysource: "compatibilitySource",
  источниксовместимости: "compatibilitySource",
  cartridgearticle: "cartridgeArticle",
  артикулкартриджа: "cartridgeArticle",
  printermanufacturer: "printerManufacturer",
  производительпринтера: "printerManufacturer",
  printermodel: "printerModel",
  модельпринтера: "printerModel",
};
const normalizeHeader = (v: string) =>
  v
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLocaleLowerCase("ru")
    .replace(/[\s\-_.\/]+/g, "");
function matrixToRows(matrix: string[][]): CatalogRow[] {
  if (!matrix.length) return [];
  const headers = matrix[0].map(
    (x) => headerAliases[normalizeHeader(x)] || normalizeHeader(x),
  );
  return matrix
    .slice(1)
    .filter((r) => r.some((c) => String(c || "").trim()))
    .map((r) =>
      Object.fromEntries(headers.map((h, i) => [h, String(r[i] ?? "").trim()])),
    );
}
function parseCsv(text: string): CatalogRow[] {
  const input = text.replace(/^\uFEFF/, "");
  const first = input.split(/\r?\n/, 1)[0] || "";
  const delimiter = [",", ";", "\t"].sort(
    (a, b) => first.split(b).length - first.split(a).length,
  )[0];
  const rows: string[][] = [];
  let row: string[] = [],
    cell = "",
    quoted = false;
  for (let i = 0; i < input.length; i++) {
    const ch = input[i];
    if (quoted) {
      if (ch === '"' && input[i + 1] === '"') {
        cell += '"';
        i++;
      } else if (ch === '"') quoted = false;
      else cell += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === delimiter) {
      row.push(cell);
      cell = "";
    } else if (ch === "\n") {
      row.push(cell.replace(/\r$/, ""));
      rows.push(row);
      row = [];
      cell = "";
    } else cell += ch;
  }
  if (cell || row.length) {
    row.push(cell.replace(/\r$/, ""));
    rows.push(row);
  }
  return matrixToRows(rows);
}
async function unzipEntry(
  bytes: Uint8Array,
  offset: number,
  method: number,
  compressedSize: number,
): Promise<Uint8Array> {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength),
    nameLength = view.getUint16(offset + 26, true),
    extraLength = view.getUint16(offset + 28, true),
    start = offset + 30 + nameLength + extraLength,
    raw = bytes.slice(start, start + compressedSize);
  if (method === 0) return raw;
  if (method !== 8)
    throw Error(
      "Формат XLSX использует неподдерживаемое сжатие (" + method + ").",
    );
  const stream = new Blob([raw])
    .stream()
    .pipeThrough(new DecompressionStream("deflate-raw"));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}
function colIndex(ref: string) {
  let n = 0;
  for (const c of ref.match(/^[A-Z]+/i)?.[0] || "") {
    n = n * 26 + c.toUpperCase().charCodeAt(0) - 64;
  }
  return n - 1;
}
async function parseXlsx(file: File): Promise<CatalogRow[]> {
  const bytes = new Uint8Array(await file.arrayBuffer()),
    view = new DataView(bytes.buffer),
    signature = 0x06054b50;
  let end = -1;
  for (let i = bytes.length - 22; i >= Math.max(0, bytes.length - 65557); i--)
    if (view.getUint32(i, true) === signature) {
      end = i;
      break;
    }
  if (end < 0) throw Error("Файл XLSX не содержит таблицу ZIP.");
  const entries = new Map<
      string,
      { offset: number; method: number; size: number }
    >(),
    count = view.getUint16(end + 10, true),
    directoryOffset = view.getUint32(end + 16, true);
  let cursor = directoryOffset;
  for (let n = 0; n < count; n++) {
    if (view.getUint32(cursor, true) !== 0x02014b50) break;
    const method = view.getUint16(cursor + 10, true),
      size = view.getUint32(cursor + 20, true),
      nameLength = view.getUint16(cursor + 28, true),
      extra = view.getUint16(cursor + 30, true),
      comment = view.getUint16(cursor + 32, true),
      offset = view.getUint32(cursor + 42, true),
      name = new TextDecoder().decode(
        bytes.slice(cursor + 46, cursor + 46 + nameLength),
      );
    entries.set(name, { offset, method, size });
    cursor += 46 + nameLength + extra + comment;
  }
  const read = async (name: string) => {
    const e = entries.get(name);
    if (!e) throw Error("В XLSX не найден файл " + name + ".");
    return new TextDecoder().decode(
      await unzipEntry(bytes, e.offset, e.method, e.size),
    );
  };
  const strings = entries.has("xl/sharedStrings.xml")
    ? [
        ...new DOMParser()
          .parseFromString(
            await read("xl/sharedStrings.xml"),
            "application/xml",
          )
          .querySelectorAll("si"),
      ].map((si) =>
        [...si.querySelectorAll("t")].map((t) => t.textContent || "").join(""),
      )
    : [];
  const sheetName = [...entries.keys()]
    .filter((k) => /^xl\/worksheets\/sheet\d+\.xml$/.test(k))
    .sort()[0];
  if (!sheetName) throw Error("В XLSX не найден лист с данными.");
  const xml = new DOMParser().parseFromString(
      await read(sheetName),
      "application/xml",
    ),
    matrix: string[][] = [];
  for (const row of [...xml.querySelectorAll("sheetData row")]) {
    const cells: string[] = [];
    for (const c of [...row.querySelectorAll("c")]) {
      const i = colIndex(c.getAttribute("r") || ""),
        v = c.querySelector("v")?.textContent || "",
        type = c.getAttribute("t");
      cells[i] =
        type === "s"
          ? strings[Number(v)] || ""
          : type === "inlineStr"
            ? c.querySelector("is t")?.textContent || ""
            : v;
    }
    matrix.push(cells.map((x) => x || ""));
  }
  return matrixToRows(matrix);
}
export async function parseCatalogFile(file: File): Promise<CatalogRow[]> {
  if (file.name.toLowerCase().endsWith(".csv"))
    return parseCsv(await file.text());
  if (file.name.toLowerCase().endsWith(".xlsx")) return parseXlsx(file);
  throw Error("Поддерживаются только CSV и XLSX.");
}
