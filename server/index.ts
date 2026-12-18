import express from "express";
import { createHash, timingSafeEqual } from "node:crypto";
import { floorPlans } from "../src/floorPlans.ts";
import { corpus1FloorPlans } from "../src/corpus1Plans.ts";
import { upmFloorPlans } from "../src/upmPlans.ts";
import { workshopsFloor1Plan } from "../src/plans/corpus-2/workshops/floor-1.ts";
import { workshopsFloor2Plan } from "../src/plans/corpus-2/workshops/floor-2.ts";
import { searchExternalCatalog } from "./catalogSources.ts";
import { isPrinterPlacementForbidden } from "../src/placementRules.ts";
import initSqlJs from "sql.js";
import fs from "node:fs";
import path from "node:path";

// Load project-level .env without requiring an additional dependency.
// Existing process environment variables take precedence over values in .env.
const envFilePath = path.resolve(process.cwd(), ".env");
if (fs.existsSync(envFilePath)) {
  for (const rawLine of fs.readFileSync(envFilePath, "utf8").split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;
    const match = line.match(
      /^(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/,
    );
    if (!match) continue;
    const key = match[1];
    let value = match[2].trim();
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    } else {
      value = value.replace(/\s+#.*$/, "").trim();
    }
    if (process.env[key] === undefined) process.env[key] = value;
  }
}

const managementPassword = process.env.ADMIN_PASSWORD;
const editPassword = process.env.EDIT_PASSWORD;
if (!managementPassword || !editPassword) {
  throw new Error(
    "Не заданы ADMIN_PASSWORD и EDIT_PASSWORD. Создайте .env в корне проекта.",
  );
}

function isPasswordValid(
  submittedPassword: unknown,
  expectedPassword: string,
): boolean {
  const submitted = createHash("sha256")
    .update(String(submittedPassword || ""))
    .digest();
  const expected = createHash("sha256").update(expectedPassword).digest();
  return (
    submitted.length === expected.length && timingSafeEqual(submitted, expected)
  );
}

const app = express();
app.use(express.json({ limit: "15mb" }));
const dbPath = process.env.PRINTOFFICE_DB_PATH
  ? path.resolve(process.env.PRINTOFFICE_DB_PATH)
  : path.resolve("data", "printoffice.sqlite");
fs.mkdirSync(path.dirname(dbPath), { recursive: true });
const SQL = await initSqlJs();
const db = fs.existsSync(dbPath)
  ? new SQL.Database(fs.readFileSync(dbPath))
  : new SQL.Database();
db.run("PRAGMA foreign_keys=ON");
db.run(
  `CREATE TABLE IF NOT EXISTS buildings(id INTEGER PRIMARY KEY,name TEXT UNIQUE NOT NULL); CREATE TABLE IF NOT EXISTS floors(id INTEGER PRIMARY KEY,building_id INTEGER NOT NULL REFERENCES buildings(id) ON DELETE CASCADE,number INTEGER NOT NULL,UNIQUE(building_id,number)); CREATE TABLE IF NOT EXISTS rooms(id INTEGER PRIMARY KEY,floor_id INTEGER NOT NULL REFERENCES floors(id) ON DELETE CASCADE,number TEXT NOT NULL,name TEXT NOT NULL DEFAULT '',UNIQUE(floor_id,number)); CREATE TABLE IF NOT EXISTS printer_models(id INTEGER PRIMARY KEY,brand TEXT NOT NULL,model TEXT NOT NULL,technology TEXT NOT NULL DEFAULT 'Лазерный',UNIQUE(brand,model)); CREATE TABLE IF NOT EXISTS cartridges(id INTEGER PRIMARY KEY,brand TEXT NOT NULL,model TEXT NOT NULL,color TEXT NOT NULL DEFAULT 'Чёрный',UNIQUE(brand,model,color)); CREATE TABLE IF NOT EXISTS compatibility(cartridge_id INTEGER REFERENCES cartridges(id) ON DELETE CASCADE,printer_model_id INTEGER REFERENCES printer_models(id) ON DELETE CASCADE,kind TEXT NOT NULL DEFAULT 'Точный',PRIMARY KEY(cartridge_id,printer_model_id)); CREATE TABLE IF NOT EXISTS printers(id INTEGER PRIMARY KEY,inventory TEXT UNIQUE NOT NULL,serial_number TEXT NOT NULL DEFAULT '',model_id INTEGER REFERENCES printer_models(id),room_id INTEGER REFERENCES rooms(id) ON DELETE SET NULL,status TEXT NOT NULL DEFAULT 'Работает',cartridge_id INTEGER REFERENCES cartridges(id) ON DELETE SET NULL,responsible TEXT NOT NULL DEFAULT '',last_refill_date TEXT NOT NULL DEFAULT '',last_cartridge_change_date TEXT NOT NULL DEFAULT '',note TEXT NOT NULL DEFAULT '');`,
);
const printerColumns = db
  .exec("PRAGMA table_info(printers)")[0]
  ?.values.map((row) => row[1]);
let printerSchemaChanged = false;
for (const [column, type] of [
  ["serial_number", "TEXT NOT NULL DEFAULT ''"],
  ["responsible", "TEXT NOT NULL DEFAULT ''"],
  ["last_refill_date", "TEXT NOT NULL DEFAULT ''"],
  ["last_cartridge_change_date", "TEXT NOT NULL DEFAULT ''"],
] as const)
  if (!printerColumns?.includes(column)) {
    db.run(`ALTER TABLE printers ADD COLUMN ${column} ${type}`);
    printerSchemaChanged = true;
  }
db.run(
  `CREATE TABLE IF NOT EXISTS printer_history(id INTEGER PRIMARY KEY,printer_id INTEGER NOT NULL REFERENCES printers(id) ON DELETE CASCADE,event_type TEXT NOT NULL,details TEXT NOT NULL DEFAULT '',created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP)`,
);
const roomColumns = db
  .exec("PRAGMA table_info(rooms)")[0]
  ?.values.map((row) => row[1]);
if (!roomColumns?.includes("map_key"))
  db.run("ALTER TABLE rooms ADD COLUMN map_key TEXT");
if (!roomColumns?.includes("display_number"))
  db.run("ALTER TABLE rooms ADD COLUMN display_number TEXT");
if (!roomColumns?.includes("section_id"))
  db.run(
    "ALTER TABLE rooms ADD COLUMN section_id TEXT NOT NULL DEFAULT 'main'",
  );
if (!roomColumns?.includes("printer_placement_allowed"))
  db.run(
    "ALTER TABLE rooms ADD COLUMN printer_placement_allowed INTEGER NOT NULL DEFAULT 1",
  );
db.run(
  "CREATE UNIQUE INDEX IF NOT EXISTS idx_rooms_map_key ON rooms(map_key) WHERE map_key IS NOT NULL",
);
db.run(`CREATE TABLE IF NOT EXISTS building_sections(id TEXT PRIMARY KEY,building_id INTEGER NOT NULL REFERENCES buildings(id),name TEXT NOT NULL,UNIQUE(building_id,name));
CREATE TABLE IF NOT EXISTS floor_plans(id TEXT PRIMARY KEY,section_id TEXT NOT NULL REFERENCES building_sections(id),floor_number INTEGER NOT NULL,title TEXT NOT NULL,UNIQUE(section_id,floor_number));
CREATE TABLE IF NOT EXISTS plan_transitions(id INTEGER PRIMARY KEY AUTOINCREMENT,source_plan_id TEXT NOT NULL REFERENCES floor_plans(id),source_room_id INTEGER NOT NULL REFERENCES rooms(id),target_plan_id TEXT NOT NULL REFERENCES floor_plans(id),target_room_id INTEGER NOT NULL REFERENCES rooms(id),kind TEXT NOT NULL DEFAULT 'walkway',UNIQUE(source_plan_id,source_room_id));
CREATE TABLE IF NOT EXISTS schema_migrations(version TEXT PRIMARY KEY,applied_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP);`);
// Additive 1.5 catalog migration. Keep the existing IDs and operational records.
for (const [table, column, type] of [
  ["printer_models", "notes", "TEXT NOT NULL DEFAULT ''"],
  ["printer_models", "created_at", "TEXT NOT NULL DEFAULT ''"],
  ["printer_models", "updated_at", "TEXT NOT NULL DEFAULT ''"],
  ["printer_models", "aliases", "TEXT NOT NULL DEFAULT ''"],
  ["printer_models", "device_type", "TEXT NOT NULL DEFAULT ''"],
  ["printer_models", "color_mode", "TEXT NOT NULL DEFAULT ''"],
  ["printer_models", "print_format", "TEXT NOT NULL DEFAULT ''"],
  ["printer_models", "source_url", "TEXT NOT NULL DEFAULT ''"],
  ["printer_models", "verified_at", "TEXT NOT NULL DEFAULT ''"],
  ["cartridges", "name", "TEXT NOT NULL DEFAULT ''"],
  ["cartridges", "article_number", "TEXT NOT NULL DEFAULT ''"],
  ["cartridges", "manufacturer", "TEXT NOT NULL DEFAULT ''"],
  ["cartridges", "notes", "TEXT NOT NULL DEFAULT ''"],
  ["cartridges", "created_at", "TEXT NOT NULL DEFAULT ''"],
  ["cartridges", "updated_at", "TEXT NOT NULL DEFAULT ''"],
  ["cartridges", "cartridge_type", "TEXT NOT NULL DEFAULT ''"],
  ["cartridges", "yield_pages", "INTEGER"],
  ["cartridges", "source_url", "TEXT NOT NULL DEFAULT ''"],
  ["cartridges", "verified_at", "TEXT NOT NULL DEFAULT ''"],
  ["cartridges", "compatibility_source", "TEXT NOT NULL DEFAULT ''"],
  ["compatibility", "notes", "TEXT NOT NULL DEFAULT ''"],
  ["compatibility", "created_at", "TEXT NOT NULL DEFAULT ''"],
  ["compatibility", "updated_at", "TEXT NOT NULL DEFAULT ''"],
  ["compatibility", "compatibility_source", "TEXT NOT NULL DEFAULT ''"],
  ["printers", "created_at", "TEXT NOT NULL DEFAULT ''"],
  ["printers", "updated_at", "TEXT NOT NULL DEFAULT ''"],
] as const) {
  const cols = db
    .exec(`PRAGMA table_info(${table})`)[0]
    ?.values.map((r) => r[1]);
  if (!cols?.includes(column))
    db.run(`ALTER TABLE ${table} ADD COLUMN ${column} ${type}`);
}
db.run(
  "UPDATE cartridges SET name=CASE WHEN trim(name)='' THEN model ELSE name END, manufacturer=CASE WHEN trim(manufacturer)='' THEN brand ELSE manufacturer END",
);
for (const t of ["printer_models", "cartridges", "compatibility", "printers"])
  db.run(
    `UPDATE ${t} SET created_at=CURRENT_TIMESTAMP,updated_at=CURRENT_TIMESTAMP WHERE created_at='' OR updated_at=''`,
  );
// Existing compatibility links were unique by this pair; rebuild to remove unsafe cascading deletes.
const compatibilityFk =
  db.exec("PRAGMA foreign_key_list(compatibility)")[0]?.values || [];
const compatibilityColumns =
  db.exec("PRAGMA table_info(compatibility)")[0]?.values.map((r) => r[1]) || [];
if (
  compatibilityFk.some((r) => r[6] === "CASCADE") ||
  !compatibilityColumns.includes("id")
) {
  db.run("PRAGMA foreign_keys=OFF");
  db.run(
    `CREATE TABLE compatibility_new(id INTEGER PRIMARY KEY AUTOINCREMENT,cartridge_id INTEGER NOT NULL REFERENCES cartridges(id) ON DELETE RESTRICT,printer_model_id INTEGER NOT NULL REFERENCES printer_models(id) ON DELETE RESTRICT,kind TEXT NOT NULL DEFAULT 'EXACT' CHECK(kind IN ('EXACT','ALTERNATIVE')),notes TEXT NOT NULL DEFAULT '',compatibility_source TEXT NOT NULL DEFAULT '',created_at TEXT NOT NULL DEFAULT '',updated_at TEXT NOT NULL DEFAULT '',UNIQUE(cartridge_id,printer_model_id))`,
  );
  db.run(
    "INSERT INTO compatibility_new(id,cartridge_id,printer_model_id,kind) SELECT rowid,cartridge_id,printer_model_id,CASE WHEN kind IN ('Альтернатива','ALTERNATIVE') THEN 'ALTERNATIVE' ELSE 'EXACT' END FROM compatibility",
  );
  db.run("DROP TABLE compatibility");
  db.run("ALTER TABLE compatibility_new RENAME TO compatibility");
  db.run("PRAGMA foreign_keys=ON");
}
db.run(
  "UPDATE compatibility SET kind=CASE WHEN kind IN ('Альтернатива','ALTERNATIVE') THEN 'ALTERNATIVE' ELSE 'EXACT' END",
);
for (const t of ["printer_models", "cartridges", "compatibility", "printers"]) {
  db.run(
    `CREATE TRIGGER IF NOT EXISTS ${t}_timestamps_insert AFTER INSERT ON ${t} BEGIN UPDATE ${t} SET created_at=CASE WHEN NEW.created_at='' THEN CURRENT_TIMESTAMP ELSE NEW.created_at END,updated_at=CASE WHEN NEW.updated_at='' THEN CURRENT_TIMESTAMP ELSE NEW.updated_at END WHERE rowid=NEW.rowid; END`,
  );
  db.run(
    `CREATE TRIGGER IF NOT EXISTS ${t}_timestamps_update AFTER UPDATE ON ${t} BEGIN UPDATE ${t} SET updated_at=CURRENT_TIMESTAMP WHERE rowid=NEW.rowid; END`,
  );
}
db.run(
  "CREATE UNIQUE INDEX IF NOT EXISTS idx_cartridges_article ON cartridges(article_number) WHERE trim(article_number)<>''",
);
db.run(
  `CREATE TABLE IF NOT EXISTS catalog_history(id INTEGER PRIMARY KEY AUTOINCREMENT,entity_type TEXT NOT NULL,entity_id INTEGER,event_type TEXT NOT NULL,details TEXT NOT NULL DEFAULT '',source_url TEXT NOT NULL DEFAULT '',created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP)`,
);
db.run(
  `CREATE TABLE IF NOT EXISTS manufacturers(id INTEGER PRIMARY KEY AUTOINCREMENT,name TEXT NOT NULL COLLATE NOCASE UNIQUE,source_url TEXT NOT NULL DEFAULT '',created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP)`,
);
const persist = () => fs.writeFileSync(dbPath, Buffer.from(db.export()));
persist();
if (printerSchemaChanged) persist();
const one = (sql: string, p: any[] = []): any => {
  const s = db.prepare(sql);
  s.bind(p);
  const row = s.step() ? s.getAsObject() : null;
  s.free();
  return row;
};
const all = (sql: string, p: any[] = []): any[] => {
  const s = db.prepare(sql);
  s.bind(p);
  const a = [];
  while (s.step()) a.push(s.getAsObject());
  s.free();
  return a;
};
const normalized = (v: any) =>
  String(v || "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLocaleLowerCase("ru")
    .replace(/ё/g, "е")
    .replace(/[\s\-‐‑‒–—_./\\,()]+/g, "")
    .trim();

// A small, manufacturer-sourced starter catalogue. It is inserted once and is
// deliberately additive: existing printer, cartridge and compatibility IDs stay intact.
const verifiedPrinterCatalogAt = "2026-12-16";
const verifiedCartridges = [
  {
    code: "CF259A",
    brand: "HP",
    model: "59A",
    name: "HP 59A LaserJet, чёрный",
    color: "Чёрный",
    yieldPages: null,
    source: "https://support.hp.com/us-en/document/c06392751",
    note: "Региональная версия 59A для Европы, России, СНГ, Ближнего Востока и Африки.",
  },
  {
    code: "CF259X",
    brand: "HP",
    model: "59X",
    name: "HP 59X LaserJet повышенной ёмкости, чёрный",
    color: "Чёрный",
    yieldPages: null,
    source: "https://support.hp.com/us-en/document/c06392751",
    note: "Региональная версия 59X для Европы, России, СНГ, Ближнего Востока и Африки.",
  },
  {
    code: "3484B002",
    brand: "Canon",
    model: "725",
    name: "Canon Cartridge 725, чёрный",
    color: "Чёрный",
    yieldPages: 1600,
    source: "https://www.canon.de/store/toner-cartridge-725/",
    note: "Оригинальный тонер Canon 725.",
  },
  {
    code: "9435B002",
    brand: "Canon",
    model: "737",
    name: "Canon Cartridge 737, чёрный",
    color: "Чёрный",
    yieldPages: 2400,
    source: "https://www.canon.de/store/toner-cartridge-737/",
    note: "Оригинальный тонер Canon 737.",
  },
  {
    code: "TN-2410",
    brand: "Brother",
    model: "TN-2410",
    name: "Brother TN-2410, стандартная ёмкость",
    color: "Чёрный",
    yieldPages: 1200,
    source:
      "https://www.brother.eu/-/media/pdf/de/line-up/brother_verbrauchsmaterial_fuer_tintenstrahl_und_laserdrucker.pdf#page=35",
    note: "Оригинальный тонер Brother; барабан DR-2400 — отдельный расходник.",
  },
  {
    code: "TN-2420",
    brand: "Brother",
    model: "TN-2420",
    name: "Brother TN-2420, повышенная ёмкость",
    color: "Чёрный",
    yieldPages: 3000,
    source:
      "https://www.brother.eu/-/media/pdf/de/line-up/brother_verbrauchsmaterial_fuer_tintenstrahl_und_laserdrucker.pdf#page=35",
    note: "Оригинальный тонер Brother; барабан DR-2400 — отдельный расходник.",
  },
  {
    code: "TK-1170",
    brand: "Kyocera",
    model: "TK-1170",
    name: "Kyocera TK-1170, чёрный",
    color: "Чёрный",
    yieldPages: 7200,
    source:
      "https://www.kyoceradocumentsolutions.eu/en/products/consumables/TK1170.html",
    note: "Оригинальный тонер Kyocera; заявленный ресурс 7 200 страниц A4.",
  },
  {
    code: "PC-211P",
    brand: "Pantum",
    model: "PC-211P",
    name: "Pantum PC-211P, чёрный",
    color: "Чёрный",
    yieldPages: 1600,
    source:
      "https://www.pantum.ru/products/laser-devices/monohromnyj-printer-p2500/",
    note: "Стартовый/сменный тонер для P2500; вариант расходника зависит от региона.",
  },
];
const verifiedPrinterModels = [
  {
    brand: "HP",
    model: "LaserJet Pro M304a",
    aliases: "M304a | M304",
    deviceType: "Принтер",
    cartridges: ["CF259A", "CF259X"],
    source: "https://support.hp.com/us-en/document/c06392751",
  },
  {
    brand: "HP",
    model: "LaserJet Pro M404dn",
    aliases: "M404dn | M404",
    deviceType: "Принтер",
    cartridges: ["CF259A", "CF259X"],
    source: "https://support.hp.com/us-en/document/c06392751",
  },
  {
    brand: "HP",
    model: "LaserJet Pro M404n",
    aliases: "M404n | M404",
    deviceType: "Принтер",
    cartridges: ["CF259A", "CF259X"],
    source: "https://support.hp.com/us-en/document/c06392751",
  },
  {
    brand: "HP",
    model: "LaserJet Pro M404dw",
    aliases: "M404dw | M404",
    deviceType: "Принтер",
    cartridges: ["CF259A", "CF259X"],
    source: "https://support.hp.com/us-en/document/c06392751",
  },
  {
    brand: "Canon",
    model: "i-SENSYS LBP6000",
    aliases: "LBP6000",
    deviceType: "Принтер",
    cartridges: ["3484B002"],
    source: "https://www.canon.de/store/toner-cartridge-725/",
  },
  {
    brand: "Canon",
    model: "i-SENSYS LBP6020",
    aliases: "LBP6020",
    deviceType: "Принтер",
    cartridges: ["3484B002"],
    source: "https://www.canon.de/store/toner-cartridge-725/",
  },
  {
    brand: "Canon",
    model: "i-SENSYS LBP6020B",
    aliases: "LBP6020B",
    deviceType: "Принтер",
    cartridges: ["3484B002"],
    source: "https://www.canon.de/store/toner-cartridge-725/",
  },
  {
    brand: "Canon",
    model: "i-SENSYS LBP6030",
    aliases: "LBP6030",
    deviceType: "Принтер",
    cartridges: ["3484B002"],
    source: "https://www.canon.de/store/toner-cartridge-725/",
  },
  {
    brand: "Canon",
    model: "i-SENSYS LBP6030B",
    aliases: "LBP6030B",
    deviceType: "Принтер",
    cartridges: ["3484B002"],
    source: "https://www.canon.de/store/toner-cartridge-725/",
  },
  {
    brand: "Canon",
    model: "i-SENSYS LBP6030w",
    aliases: "LBP6030w",
    deviceType: "Принтер",
    cartridges: ["3484B002"],
    source: "https://www.canon.de/store/toner-cartridge-725/",
  },
  {
    brand: "Canon",
    model: "i-SENSYS MF3010",
    aliases: "MF3010",
    deviceType: "МФУ",
    cartridges: ["3484B002"],
    source: "https://www.canon.de/store/toner-cartridge-725/",
  },
  {
    brand: "Canon",
    model: "i-SENSYS MF211",
    aliases: "MF211",
    deviceType: "МФУ",
    cartridges: ["9435B002"],
    source: "https://www.canon.de/store/toner-cartridge-737/",
  },
  {
    brand: "Canon",
    model: "i-SENSYS MF212w",
    aliases: "MF212w",
    deviceType: "МФУ",
    cartridges: ["9435B002"],
    source: "https://www.canon.de/store/toner-cartridge-737/",
  },
  {
    brand: "Canon",
    model: "i-SENSYS MF216n",
    aliases: "MF216n",
    deviceType: "МФУ",
    cartridges: ["9435B002"],
    source: "https://www.canon.de/store/toner-cartridge-737/",
  },
  {
    brand: "Canon",
    model: "i-SENSYS MF217w",
    aliases: "MF217w",
    deviceType: "МФУ",
    cartridges: ["9435B002"],
    source: "https://www.canon.de/store/toner-cartridge-737/",
  },
  {
    brand: "Canon",
    model: "i-SENSYS MF226dn",
    aliases: "MF226dn",
    deviceType: "МФУ",
    cartridges: ["9435B002"],
    source: "https://www.canon.de/store/toner-cartridge-737/",
  },
  {
    brand: "Canon",
    model: "i-SENSYS MF229dw",
    aliases: "MF229dw",
    deviceType: "МФУ",
    cartridges: ["9435B002"],
    source: "https://www.canon.de/store/toner-cartridge-737/",
  },
  {
    brand: "Canon",
    model: "i-SENSYS MF231",
    aliases: "MF231",
    deviceType: "МФУ",
    cartridges: ["9435B002"],
    source: "https://www.canon.de/store/toner-cartridge-737/",
  },
  {
    brand: "Canon",
    model: "i-SENSYS MF232w",
    aliases: "MF232w",
    deviceType: "МФУ",
    cartridges: ["9435B002"],
    source: "https://www.canon.de/store/toner-cartridge-737/",
  },
  {
    brand: "Canon",
    model: "i-SENSYS MF237w",
    aliases: "MF237w",
    deviceType: "МФУ",
    cartridges: ["9435B002"],
    source: "https://www.canon.de/store/toner-cartridge-737/",
  },
  {
    brand: "Canon",
    model: "i-SENSYS MF244dw",
    aliases: "MF244dw",
    deviceType: "МФУ",
    cartridges: ["9435B002"],
    source: "https://www.canon.de/store/toner-cartridge-737/",
  },
  {
    brand: "Canon",
    model: "i-SENSYS MF247dw",
    aliases: "MF247dw",
    deviceType: "МФУ",
    cartridges: ["9435B002"],
    source: "https://www.canon.de/store/toner-cartridge-737/",
  },
  {
    brand: "Canon",
    model: "i-SENSYS MF249dw",
    aliases: "MF249dw",
    deviceType: "МФУ",
    cartridges: ["9435B002"],
    source: "https://www.canon.de/store/toner-cartridge-737/",
  },
  {
    brand: "Brother",
    model: "HL-L2310D",
    aliases: "HL L2310D",
    deviceType: "Принтер",
    cartridges: ["TN-2410", "TN-2420"],
    source:
      "https://www.brother.eu/-/media/pdf/de/line-up/brother_verbrauchsmaterial_fuer_tintenstrahl_und_laserdrucker.pdf#page=35",
  },
  {
    brand: "Brother",
    model: "HL-L2350DW",
    aliases: "HL L2350DW",
    deviceType: "Принтер",
    cartridges: ["TN-2410", "TN-2420"],
    source:
      "https://www.brother.eu/-/media/pdf/de/line-up/brother_verbrauchsmaterial_fuer_tintenstrahl_und_laserdrucker.pdf#page=35",
  },
  {
    brand: "Brother",
    model: "HL-L2357DW",
    aliases: "HL L2357DW",
    deviceType: "Принтер",
    cartridges: ["TN-2410", "TN-2420"],
    source:
      "https://www.brother.eu/-/media/pdf/de/line-up/brother_verbrauchsmaterial_fuer_tintenstrahl_und_laserdrucker.pdf#page=35",
  },
  {
    brand: "Brother",
    model: "HL-L2370DN",
    aliases: "HL L2370DN",
    deviceType: "Принтер",
    cartridges: ["TN-2410", "TN-2420"],
    source:
      "https://www.brother.eu/-/media/pdf/de/line-up/brother_verbrauchsmaterial_fuer_tintenstrahl_und_laserdrucker.pdf#page=35",
  },
  {
    brand: "Brother",
    model: "HL-L2375DW",
    aliases: "HL L2375DW",
    deviceType: "Принтер",
    cartridges: ["TN-2410", "TN-2420"],
    source:
      "https://www.brother.eu/-/media/pdf/de/line-up/brother_verbrauchsmaterial_fuer_tintenstrahl_und_laserdrucker.pdf#page=35",
  },
  {
    brand: "Brother",
    model: "DCP-L2510D",
    aliases: "DCP L2510D",
    deviceType: "МФУ",
    cartridges: ["TN-2410", "TN-2420"],
    source:
      "https://www.brother.eu/-/media/pdf/de/line-up/brother_verbrauchsmaterial_fuer_tintenstrahl_und_laserdrucker.pdf#page=35",
  },
  {
    brand: "Brother",
    model: "DCP-L2530DW",
    aliases: "DCP L2530DW",
    deviceType: "МФУ",
    cartridges: ["TN-2410", "TN-2420"],
    source:
      "https://www.brother.eu/-/media/pdf/de/line-up/brother_verbrauchsmaterial_fuer_tintenstrahl_und_laserdrucker.pdf#page=35",
  },
  {
    brand: "Brother",
    model: "DCP-L2550DN",
    aliases: "DCP L2550DN",
    deviceType: "МФУ",
    cartridges: ["TN-2410", "TN-2420"],
    source:
      "https://www.brother.eu/-/media/pdf/de/line-up/brother_verbrauchsmaterial_fuer_tintenstrahl_und_laserdrucker.pdf#page=35",
  },
  {
    brand: "Brother",
    model: "MFC-L2710DN",
    aliases: "MFC L2710DN",
    deviceType: "МФУ",
    cartridges: ["TN-2410", "TN-2420"],
    source:
      "https://www.brother.eu/-/media/pdf/de/line-up/brother_verbrauchsmaterial_fuer_tintenstrahl_und_laserdrucker.pdf#page=35",
  },
  {
    brand: "Brother",
    model: "MFC-L2710DW",
    aliases: "MFC L2710DW",
    deviceType: "МФУ",
    cartridges: ["TN-2410", "TN-2420"],
    source:
      "https://www.brother.eu/-/media/pdf/de/line-up/brother_verbrauchsmaterial_fuer_tintenstrahl_und_laserdrucker.pdf#page=35",
  },
  {
    brand: "Brother",
    model: "MFC-L2730DW",
    aliases: "MFC L2730DW",
    deviceType: "МФУ",
    cartridges: ["TN-2410", "TN-2420"],
    source:
      "https://www.brother.eu/-/media/pdf/de/line-up/brother_verbrauchsmaterial_fuer_tintenstrahl_und_laserdrucker.pdf#page=35",
  },
  {
    brand: "Brother",
    model: "MFC-L2750DW",
    aliases: "MFC L2750DW",
    deviceType: "МФУ",
    cartridges: ["TN-2410", "TN-2420"],
    source:
      "https://www.brother.eu/-/media/pdf/de/line-up/brother_verbrauchsmaterial_fuer_tintenstrahl_und_laserdrucker.pdf#page=35",
  },
  {
    brand: "Kyocera",
    model: "ECOSYS M2040dn",
    aliases: "M2040dn",
    deviceType: "МФУ",
    cartridges: ["TK-1170"],
    source:
      "https://www.kyoceradocumentsolutions.eu/en/products/consumables/TK1170.html",
  },
  {
    brand: "Kyocera",
    model: "ECOSYS M2540dn",
    aliases: "M2540dn",
    deviceType: "МФУ",
    cartridges: ["TK-1170"],
    source:
      "https://www.kyoceradocumentsolutions.eu/en/products/consumables/TK1170.html",
  },
  {
    brand: "Kyocera",
    model: "ECOSYS M2640idw",
    aliases: "M2640idw",
    deviceType: "МФУ",
    cartridges: ["TK-1170"],
    source:
      "https://www.kyoceradocumentsolutions.eu/en/products/consumables/TK1170.html",
  },
  {
    brand: "Pantum",
    model: "P2500",
    aliases: "Pantum P2500",
    deviceType: "Принтер",
    cartridges: ["PC-211P"],
    source:
      "https://www.pantum.ru/products/laser-devices/monohromnyj-printer-p2500/",
  },
];
if (
  !one(
    "SELECT version FROM schema_migrations WHERE version='verified-printer-catalog-2026-12-16'",
  )
) {
  db.run("BEGIN");
  try {
    const cartridgeIds = new Map<string, number>();
    for (const c of verifiedCartridges) {
      let found = one("SELECT id FROM cartridges WHERE article_number=?", [
        c.code,
      ]);
      if (!found) {
        db.run(
          "INSERT OR IGNORE INTO cartridges(brand,model,color,name,article_number,manufacturer,notes,cartridge_type,yield_pages,source_url,verified_at,compatibility_source) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)",
          [
            c.brand,
            c.model,
            c.color,
            c.name,
            c.code,
            c.brand,
            c.note,
            "Тонер",
            c.yieldPages,
            c.source,
            verifiedPrinterCatalogAt,
            c.source,
          ],
        );
        found =
          one("SELECT id FROM cartridges WHERE article_number=?", [c.code]) ||
          one(
            "SELECT id FROM cartridges WHERE brand=? AND model=? AND color=?",
            [c.brand, c.model, c.color],
          );
      }
      if (found) {
        cartridgeIds.set(c.code, Number(found.id));
        db.run(
          "UPDATE cartridges SET name=CASE WHEN trim(name)='' THEN ? ELSE name END,article_number=CASE WHEN trim(article_number)='' THEN ? ELSE article_number END,manufacturer=CASE WHEN trim(manufacturer)='' THEN ? ELSE manufacturer END,source_url=CASE WHEN trim(source_url)='' THEN ? ELSE source_url END,verified_at=CASE WHEN trim(verified_at)='' THEN ? ELSE verified_at END,compatibility_source=CASE WHEN trim(compatibility_source)='' THEN ? ELSE compatibility_source END WHERE id=?",
          [
            c.name,
            c.code,
            c.brand,
            c.source,
            verifiedPrinterCatalogAt,
            c.source,
            Number(found.id),
          ],
        );
      }
    }
    const modelIds = new Map<string, number>();
    for (const m of verifiedPrinterModels) {
      let found = one(
        "SELECT id FROM printer_models WHERE lower(brand)=lower(?) AND lower(model)=lower(?)",
        [m.brand, m.model],
      );
      if (!found) {
        db.run(
          "INSERT OR IGNORE INTO printer_models(brand,model,technology,notes,aliases,device_type,color_mode,print_format,source_url,verified_at) VALUES (?,?,?,?,?,?,?,?,?,?)",
          [
            m.brand,
            m.model,
            "Лазерный",
            "Совместимость расходников подтверждена производителем.",
            m.aliases,
            m.deviceType,
            "Чёрно-белый",
            "A4",
            m.source,
            verifiedPrinterCatalogAt,
          ],
        );
        found = one(
          "SELECT id FROM printer_models WHERE lower(brand)=lower(?) AND lower(model)=lower(?)",
          [m.brand, m.model],
        );
      }
      if (found) {
        modelIds.set(m.brand + "|" + m.model, Number(found.id));
        db.run(
          "UPDATE printer_models SET aliases=CASE WHEN trim(aliases)='' THEN ? ELSE aliases END,device_type=CASE WHEN trim(device_type)='' THEN ? ELSE device_type END,source_url=CASE WHEN trim(source_url)='' THEN ? ELSE source_url END,verified_at=CASE WHEN trim(verified_at)='' THEN ? ELSE verified_at END WHERE id=?",
          [
            m.aliases,
            m.deviceType,
            m.source,
            verifiedPrinterCatalogAt,
            Number(found.id),
          ],
        );
      }
    }
    const compatibilityByModel: any[] = [];
    for (const m of verifiedPrinterModels) {
      const modelId = modelIds.get(m.brand + "|" + m.model);
      if (!modelId) continue;
      for (const code of m.cartridges) {
        const cartridgeId = cartridgeIds.get(code);
        if (!cartridgeId) continue;
        compatibilityByModel.push({
          modelId,
          cartridgeId,
          source:
            verifiedCartridges.find((x) => x.code === code)?.source || m.source,
        });
      }
    }
    for (const link of compatibilityByModel) {
      db.run(
        "INSERT OR IGNORE INTO compatibility(cartridge_id,printer_model_id,kind,notes,compatibility_source,created_at,updated_at) VALUES (?,?,?,?,?,?,?)",
        [
          link.cartridgeId,
          link.modelId,
          "EXACT",
          "Совместимость указана производителем.",
          link.source,
          verifiedPrinterCatalogAt,
          verifiedPrinterCatalogAt,
        ],
      );
    }
    db.run(
      "INSERT INTO schema_migrations(version) VALUES ('verified-printer-catalog-2026-12-16')",
    );
    db.run("COMMIT");
    persist();
  } catch (e) {
    try {
      db.run("ROLLBACK");
    } catch {}
    throw e;
  }
}
// Canon laser catalogue expansion. A separate migration keeps this additive on top
// of the earlier multi-brand seed and preserves all existing equipment IDs.
const canonLaserCatalogVerifiedAt = "2026-12-16";
const canonLaserCartridges = [
  // Legacy monochrome cartridges.
  {
    key: "703",
    model: "703",
    color: "Чёрный",
    article: "7616A005",
    name: "Canon Cartridge 703, чёрный",
    source:
      "https://www.canon.de/store/canon-703-toner-cartridge-schwarz/7616A005/",
    yieldPages: 2000,
  },
  {
    key: "725",
    model: "725",
    color: "Чёрный",
    article: "3484B002",
    name: "Canon Cartridge 725, чёрный",
    source: "https://www.canon.de/store/toner-cartridge-725/",
    yieldPages: 1600,
  },
  {
    key: "737",
    model: "737",
    color: "Чёрный",
    article: "9435B002",
    name: "Canon Cartridge 737, чёрный",
    source: "https://www.canon.de/store/toner-cartridge-737/",
    yieldPages: 2400,
  },
  {
    key: "FX10",
    model: "FX10",
    color: "Чёрный",
    article: "0263B002",
    name: "Canon FX10, чёрный",
    source: "https://www.canon.de/store/canon-fx10-toner-cartridge/0263B002/",
    yieldPages: null,
  },
  {
    key: "728",
    model: "728",
    color: "Чёрный",
    article: "3500B002",
    name: "Canon Cartridge 728, чёрный",
    source: "https://www.canon.de/store/canon-728-toner-cartridge/3500B002/",
    yieldPages: 2100,
  },
  {
    key: "719",
    model: "719",
    color: "Чёрный",
    article: "3479B002",
    name: "Canon Cartridge 719, чёрный",
    source: "https://www.canon.de/store/canon-719-toner-cartridge/3479B002/",
    yieldPages: 2100,
  },
  {
    key: "052",
    model: "052",
    color: "Чёрный",
    article: "052-BK",
    name: "Canon Cartridge 052, чёрный",
    source: "https://www.canon.de/store/toner-cartridge-052/",
    yieldPages: 3100,
  },
  {
    key: "052H",
    model: "052H",
    color: "Чёрный",
    article: "052H-BK",
    name: "Canon Cartridge 052H, чёрный, повышенная ёмкость",
    source:
      "https://www.canon.de/store/canon-cartridge-052h-all-in-one-toner-cartridge-schwarz/2200C002/",
    yieldPages: 9200,
  },
  {
    key: "051",
    model: "051",
    color: "Чёрный",
    article: "051-BK",
    name: "Canon Cartridge 051, чёрный",
    source: "https://www.canon.de/store/toner-cartridge-051/",
    yieldPages: null,
  },
  {
    key: "056",
    model: "056",
    color: "Чёрный",
    article: "056-BK",
    name: "Canon Cartridge 056, чёрный",
    source: "https://www.canon.de/store/toner-cartridge-056/",
    yieldPages: null,
  },
  {
    key: "057",
    model: "057",
    color: "Чёрный",
    article: "057-BK",
    name: "Canon Cartridge 057, чёрный",
    source: "https://www.canon.de/store/toner-cartridge-057/",
    yieldPages: 3100,
  },
  {
    key: "071",
    model: "071",
    color: "Чёрный",
    article: "071-BK",
    name: "Canon Cartridge 071, чёрный",
    source:
      "https://www.canon.de/store/canon-071-black-toner-cartridge/5645C002/",
    yieldPages: 1200,
  },
  {
    key: "047",
    model: "047",
    color: "Чёрный",
    article: "2164C002",
    name: "Canon Cartridge 047, чёрный",
    source:
      "https://www.canon.de/store/canon-047-toner-cartridge-schwarz/2164C002/",
    yieldPages: 1600,
  },
  {
    key: "EP-22",
    model: "EP-22",
    color: "Чёрный",
    article: "1550A003",
    name: "Canon EP-22, чёрный",
    source: "https://www.canon.de/store/canon-ep-22-toner-cartridge/1550A003/",
    yieldPages: 2500,
  },
  {
    key: "EP-27",
    model: "EP-27",
    color: "Чёрный",
    article: "8489A002",
    name: "Canon EP-27, чёрный",
    source: "https://www.canon.de/store/canon-ep-27-toner-cartridge/8489A002/",
    yieldPages: 2500,
  },
  {
    key: "FX3",
    model: "FX3",
    color: "Чёрный",
    article: "1557A003",
    name: "Canon FX3, чёрный",
    source: "https://www.canon.de/store/canon-fx3-toner-cartridge/1557A003/",
    yieldPages: null,
  },
  {
    key: "070",
    model: "070",
    color: "Чёрный",
    article: "070-BK",
    name: "Canon Cartridge 070, чёрный",
    source: "https://www.canon.de/store/toner-cartridge-070/",
    yieldPages: null,
  },
  {
    key: "070H",
    model: "070H",
    color: "Чёрный",
    article: "070H-BK",
    name: "Canon Cartridge 070H, чёрный, повышенная ёмкость",
    source:
      "https://www.canon.de/store/canon-070h-ergiebige-schwarz-toner-cartridge/5640C002/",
    yieldPages: 10200,
  },
  // Colour laser families: separate colour cartridges are represented as separate supplies.
  ...["BK", "C", "M", "Y"].map((suffix) => ({
    key: `716${suffix}`,
    model: `716${suffix}`,
    color:
      suffix === "BK"
        ? "Чёрный"
        : suffix === "C"
          ? "Голубой"
          : suffix === "M"
            ? "Пурпурный"
            : "Жёлтый",
    article: `716-${suffix}`,
    name: `Canon Cartridge 716 ${suffix}`,
    source: "https://www.canon.de/store/toner-cartridge-716/",
    yieldPages: null,
  })),
  ...["BK", "C", "M", "Y"].map((suffix) => ({
    key: `718${suffix}`,
    model: `718${suffix}`,
    color:
      suffix === "BK"
        ? "Чёрный"
        : suffix === "C"
          ? "Голубой"
          : suffix === "M"
            ? "Пурпурный"
            : "Жёлтый",
    article: `718-${suffix}`,
    name: `Canon Cartridge 718 ${suffix}`,
    source: "https://www.canon.de/store/toner-cartridge-718/",
    yieldPages: null,
  })),
  ...["BK", "C", "M", "Y"].map((suffix) => ({
    key: `729${suffix}`,
    model: `729${suffix}`,
    color:
      suffix === "BK"
        ? "Чёрный"
        : suffix === "C"
          ? "Голубой"
          : suffix === "M"
            ? "Пурпурный"
            : "Жёлтый",
    article: `729-${suffix}`,
    name: `Canon Cartridge 729 ${suffix}`,
    source:
      "https://www.canon.de/store/canon-729bk-toner-cartridge-schwarz/4370B002/",
    yieldPages: null,
  })),
  ...["BK", "C", "M", "Y"].map((suffix) => ({
    key: `054${suffix}`,
    model: `054${suffix}`,
    color:
      suffix === "BK"
        ? "Чёрный"
        : suffix === "C"
          ? "Голубой"
          : suffix === "M"
            ? "Пурпурный"
            : "Жёлтый",
    article: `054-${suffix}`,
    name: `Canon Cartridge 054 ${suffix}`,
    source: "https://www.canon.de/store/toner-cartridge-054/",
    yieldPages: null,
  })),
  ...["BK", "C", "M", "Y"].map((suffix) => ({
    key: `055${suffix}`,
    model: `055${suffix}`,
    color:
      suffix === "BK"
        ? "Чёрный"
        : suffix === "C"
          ? "Голубой"
          : suffix === "M"
            ? "Пурпурный"
            : "Жёлтый",
    article: `055-${suffix}`,
    name: `Canon Cartridge 055 ${suffix}`,
    source: "https://www.canon.de/store/toner-cartridge-055/",
    yieldPages: null,
  })),
  ...["BK", "C", "M", "Y"].map((suffix) => ({
    key: `067${suffix}`,
    model: `067${suffix}`,
    color:
      suffix === "BK"
        ? "Чёрный"
        : suffix === "C"
          ? "Голубой"
          : suffix === "M"
            ? "Пурпурный"
            : "Жёлтый",
    article: `067-${suffix}`,
    name: `Canon Cartridge 067 ${suffix}`,
    source: "https://www.canon.de/store/toner-cartridge-067/",
    yieldPages: null,
  })),
  ...["BK", "C", "M", "Y"].map((suffix) => ({
    key: `069${suffix}`,
    model: `069${suffix}`,
    color:
      suffix === "BK"
        ? "Чёрный"
        : suffix === "C"
          ? "Голубой"
          : suffix === "M"
            ? "Пурпурный"
            : "Жёлтый",
    article: `069-${suffix}`,
    name: `Canon Cartridge 069 ${suffix}`,
    source: "https://www.canon.de/store/toner-cartridge-069/",
    yieldPages: null,
  })),
  ...["BK", "C", "M", "Y"].map((suffix) => ({
    key: `069H${suffix}`,
    model: `069H${suffix}`,
    color:
      suffix === "BK"
        ? "Чёрный"
        : suffix === "C"
          ? "Голубой"
          : suffix === "M"
            ? "Пурпурный"
            : "Жёлтый",
    article: `069H-${suffix}`,
    name: `Canon Cartridge 069H ${suffix}, повышенная ёмкость`,
    source:
      "https://www.canon.de/store/canon-069h-black-toner-cartridge/5098C002/",
    yieldPages: null,
  })),
];

// Model arrays below are copied from Canon Germany's official consumables pages.
// A model is only connected to a cartridge family where Canon lists that model.
const canonLaserFamilies: Array<{
  family: string;
  prefix?: string;
  source: string;
  color?: boolean;
  models: string[];
}> = [
  {
    family: "703",
    source:
      "https://www.canon.de/store/canon-703-toner-cartridge-schwarz/7616A005/",
    models: ["LBP2900", "LBP2900B", "LBP3000"],
  },
  {
    family: "FX10",
    prefix: "i-SENSYS",
    source: "https://www.canon.de/store/canon-fx10-toner-cartridge/0263B002/",
    models: [
      "MF4010",
      "MF4018",
      "MF4120",
      "MF4140",
      "MF4150",
      "MF4270",
      "MF4320d",
      "MF4330d",
      "MF4340d",
      "MF4350d",
      "MF4370dn",
      "MF4380dn",
      "MF4660PL",
      "MF4690PL",
    ],
  },
  {
    family: "FX10",
    prefix: "FAX-",
    source: "https://www.canon.de/store/canon-fx10-toner-cartridge/0263B002/",
    models: ["L100", "L120", "L140", "L160"],
  },
  {
    family: "FX10",
    prefix: "",
    source: "https://www.canon.de/store/canon-fx10-toner-cartridge/0263B002/",
    models: ["PC-D440", "PC-D450"],
  },
  {
    family: "728",
    source: "https://www.canon.de/store/canon-728-toner-cartridge/3500B002/",
    models: [
      "MF4410",
      "MF4430",
      "MF4450",
      "MF4550d",
      "MF4570dn",
      "MF4580dn",
      "MF4730",
      "MF4750",
      "MF4780w",
      "MF4870dn",
      "MF4890dw",
    ],
  },
  {
    family: "719",
    source: "https://www.canon.de/store/canon-719-toner-cartridge/3479B002/",
    models: [
      "LBP6300dn",
      "LBP6310dn",
      "LBP6650dn",
      "LBP6670dn",
      "LBP6680x",
      "MF5840dn",
      "MF5880dn",
      "MF5940dn",
      "MF5980dw",
      "MF6140dn",
      "MF6180dw",
      "MF411dw",
    ],
  },
  {
    family: "052",
    source: "https://www.canon.de/store/toner-cartridge-052/",
    models: [
      "LBP212dw",
      "LBP214dw",
      "LBP215x",
      "MF421dw",
      "MF426dw",
      "MF428x",
      "MF429x",
    ],
  },
  {
    family: "052H",
    source:
      "https://www.canon.de/store/canon-cartridge-052h-all-in-one-toner-cartridge-schwarz/2200C002/",
    models: [
      "LBP212dw",
      "LBP214dw",
      "LBP215x",
      "MF421dw",
      "MF426dw",
      "MF428x",
      "MF429x",
    ],
  },
  {
    family: "051",
    source: "https://www.canon.de/store/toner-cartridge-051/",
    models: ["LBP162dw", "MF264dw", "MF267dw", "MF269dw"],
  },
  {
    family: "056",
    source: "https://www.canon.de/store/toner-cartridge-056/",
    models: ["LBP325x", "MF542x", "MF543x", "MF552dw", "MF553dw"],
  },
  {
    family: "057",
    source: "https://www.canon.de/store/toner-cartridge-057/",
    models: [
      "LBP223dw",
      "LBP226dw",
      "LBP233dw",
      "LBP236dw",
      "MF443dw",
      "MF445dw",
      "MF453dw",
      "MF455dw",
    ],
  },
  {
    family: "071",
    source:
      "https://www.canon.de/store/canon-071-black-toner-cartridge/5645C002/",
    models: ["LBP122dw", "MF272dw", "MF275dw"],
  },
  {
    family: "070",
    source: "https://www.canon.de/store/toner-cartridge-070/",
    models: [
      "LBP243dw",
      "LBP246dw",
      "LBP243dw II",
      "LBP246dw II",
      "MF461dw",
      "MF463dw",
      "MF465dw",
      "MF461dw II",
      "MF463dw II",
      "MF465dw II",
    ],
  },
  {
    family: "070H",
    source:
      "https://www.canon.de/store/canon-070h-ergiebige-schwarz-toner-cartridge/5640C002/",
    models: [
      "LBP243dw",
      "LBP246dw",
      "LBP243dw II",
      "LBP246dw II",
      "MF461dw",
      "MF463dw",
      "MF465dw",
      "MF461dw II",
      "MF463dw II",
      "MF465dw II",
    ],
  },
  {
    family: "EP-22",
    prefix: "Laser Shot",
    source: "https://www.canon.de/store/canon-ep-22-toner-cartridge/1550A003/",
    models: ["LBP1120"],
  },
  {
    family: "EP-22",
    prefix: "",
    source: "https://www.canon.de/store/canon-ep-22-toner-cartridge/1550A003/",
    models: ["LBP800", "LBP810"],
  },
  {
    family: "EP-27",
    prefix: "Laser Base",
    source: "https://www.canon.de/store/canon-ep-27-toner-cartridge/8489A002/",
    models: [
      "MF3110",
      "MF3240",
      "MF5630",
      "MF5650",
      "MF5730",
      "MF5750",
      "MF5770",
    ],
  },
  {
    family: "EP-27",
    prefix: "i-SENSYS",
    source: "https://www.canon.de/store/canon-ep-27-toner-cartridge/8489A002/",
    models: ["MF3220", "MF3228"],
  },
  {
    family: "EP-27",
    prefix: "Laser Shot",
    source: "https://www.canon.de/store/canon-ep-27-toner-cartridge/8489A002/",
    models: ["LBP3200"],
  },
  {
    family: "FX3",
    prefix: "FAX-",
    source: "https://www.canon.de/store/toner-cartridge-fx3/",
    models: [
      "L240",
      "L250",
      "L260",
      "L220",
      "L200",
      "L260i",
      "L360",
      "L350",
      "L300",
      "L295",
      "L280",
      "L290",
    ],
  },
  {
    family: "047",
    source:
      "https://www.canon.de/store/canon-047-toner-cartridge-schwarz/2164C002/",
    models: ["LBP112", "LBP113w", "MF112", "MF113w"],
  },
  {
    family: "725",
    source: "https://www.canon.de/store/toner-cartridge-725/",
    models: [
      "LBP6000",
      "LBP6020",
      "LBP6020B",
      "LBP6030",
      "LBP6030B",
      "LBP6030w",
      "MF3010",
    ],
  },
  {
    family: "737",
    source: "https://www.canon.de/store/toner-cartridge-737/",
    models: [
      "MF211",
      "MF212w",
      "MF216n",
      "MF217w",
      "MF226dn",
      "MF229dw",
      "MF231",
      "MF232w",
      "MF237w",
      "MF244dw",
      "MF247dw",
      "MF249dw",
    ],
  },
  {
    family: "054",
    source: "https://www.canon.de/store/toner-cartridge-054/",
    color: true,
    models: ["LBP621Cw", "LBP623Cdw", "MF641Cw", "MF643Cdw", "MF645Cx"],
  },
  {
    family: "055",
    source: "https://www.canon.de/store/toner-cartridge-055/",
    color: true,
    models: ["LBP663Cdw", "LBP664Cx", "MF742Cdw", "MF744Cdw", "MF746Cx"],
  },
  {
    family: "067",
    source: "https://www.canon.de/store/toner-cartridge-067/",
    color: true,
    models: ["LBP631Cw", "LBP633Cdw", "MF651Cw", "MF655Cdw", "MF657Cdw"],
  },
  {
    family: "069",
    source: "https://www.canon.de/store/toner-cartridge-069/",
    color: true,
    models: [
      "LBP673Cdw",
      "LBP673Cdw II",
      "MF752Cdw",
      "MF754Cdw",
      "MF752Cdw II",
      "MF754Cdw II",
    ],
  },
  {
    family: "069H",
    source:
      "https://www.canon.de/store/canon-069h-black-toner-cartridge/5098C002/",
    color: true,
    models: [
      "LBP673Cdw",
      "LBP673Cdw II",
      "MF752Cdw",
      "MF754Cdw",
      "MF752Cdw II",
      "MF754Cdw II",
    ],
  },
  {
    family: "716",
    source: "https://www.canon.de/store/toner-cartridge-716/",
    color: true,
    models: [
      "LBP5050",
      "LBP5050n",
      "MF8030Cn",
      "MF8040Cn",
      "MF8050Cn",
      "MF8080Cw",
    ],
  },
  {
    family: "718",
    source: "https://www.canon.de/store/toner-cartridge-718/",
    color: true,
    models: [
      "LBP7200Cdn",
      "LBP7210Cdn",
      "LBP7660Cdn",
      "LBP7680Cx",
      "MF729Cx",
      "MF728Cdw",
      "MF724Cdw",
      "MF8330Cdn",
      "MF8340Cdn",
      "MF8350Cdn",
      "MF8360Cdn",
      "MF8380Cdw",
      "MF8540Cdn",
      "MF8550Cdn",
      "MF8580Cdw",
    ],
  },
  {
    family: "729",
    source:
      "https://www.canon.de/store/canon-729bk-toner-cartridge-schwarz/4370B002/",
    color: true,
    models: ["LBP7010C", "LBP7018C"],
  },
];

if (
  !one(
    "SELECT version FROM schema_migrations WHERE version='canon-laser-catalog-2026-12-16-v1'",
  )
) {
  db.run("BEGIN");
  try {
    const canonCartridgeIds = new Map<string, number>();
    for (const c of canonLaserCartridges) {
      let found = one("SELECT id FROM cartridges WHERE article_number=?", [
        c.article,
      ]);
      if (!found)
        found = one(
          "SELECT id FROM cartridges WHERE lower(brand)='canon' AND lower(model)=lower(?) AND lower(color)=lower(?)",
          [c.model, c.color],
        );
      if (!found) {
        db.run(
          "INSERT OR IGNORE INTO cartridges(brand,model,color,name,article_number,manufacturer,notes,cartridge_type,yield_pages,source_url,verified_at,compatibility_source) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)",
          [
            "Canon",
            c.model,
            c.color,
            c.name,
            c.article,
            "Canon",
            "Оригинальный расходный материал Canon. Цветовое обозначение — согласно каталогу производителя.",
            "Тонер",
            c.yieldPages,
            c.source,
            canonLaserCatalogVerifiedAt,
            c.source,
          ],
        );
        found =
          one("SELECT id FROM cartridges WHERE article_number=?", [
            c.article,
          ]) ||
          one(
            "SELECT id FROM cartridges WHERE lower(brand)='canon' AND lower(model)=lower(?) AND lower(color)=lower(?)",
            [c.model, c.color],
          );
      }
      if (found) {
        canonCartridgeIds.set(c.key, Number(found.id));
        db.run(
          "UPDATE cartridges SET name=CASE WHEN trim(name)='' THEN ? ELSE name END,article_number=CASE WHEN trim(article_number)='' THEN ? ELSE article_number END,manufacturer=CASE WHEN trim(manufacturer)='' THEN 'Canon' ELSE manufacturer END,source_url=CASE WHEN trim(source_url)='' THEN ? ELSE source_url END,verified_at=CASE WHEN trim(verified_at)='' THEN ? ELSE verified_at END,compatibility_source=CASE WHEN trim(compatibility_source)='' THEN ? ELSE compatibility_source END WHERE id=?",
          [
            c.name,
            c.article,
            c.source,
            canonLaserCatalogVerifiedAt,
            c.source,
            Number(found.id),
          ],
        );
      }
    }

    const canonModelToCartridges: Array<{
      modelId: number;
      cartridgeId: number;
      source: string;
    }> = [];
    for (const family of canonLaserFamilies) {
      const suffixes = family.color ? ["BK", "C", "M", "Y"] : [""];
      for (const shortModel of family.models) {
        const modelPrefix = family.prefix ?? "i-SENSYS";
        const fullModel = modelPrefix
          ? modelPrefix.endsWith("-")
            ? `${modelPrefix}${shortModel}`
            : `${modelPrefix} ${shortModel}`
          : shortModel;
        const aliases = `${shortModel} | Canon ${shortModel} | ${shortModel.replace(/([A-Z]+)([0-9])/, "$1 $2")} | ${fullModel} | ${fullModel.replace(/\s+/g, "-")}`;
        const isMfp =
          shortModel.startsWith("MF") || shortModel.startsWith("PC-D");
        const isFax =
          modelPrefix.startsWith("FAX") || shortModel.startsWith("FAX-");
        const deviceType = isMfp ? "МФУ" : isFax ? "Факс" : "Принтер";
        const colorMode = family.color ? "Цветной" : "Чёрно-белый";
        let modelRow = one(
          "SELECT id FROM printer_models WHERE lower(brand)='canon' AND (lower(model)=lower(?) OR lower(model)=lower(?)) ORDER BY CASE WHEN lower(model)=lower(?) THEN 0 ELSE 1 END LIMIT 1",
          [fullModel, shortModel, fullModel],
        );
        if (!modelRow) {
          db.run(
            "INSERT OR IGNORE INTO printer_models(brand,model,technology,notes,aliases,device_type,color_mode,print_format,source_url,verified_at) VALUES (?,?,?,?,?,?,?,?,?,?)",
            [
              "Canon",
              fullModel,
              "Лазерный",
              "Модель из официального европейского каталога Canon; расходники привязаны по списку совместимости производителя.",
              aliases,
              deviceType,
              colorMode,
              "A4",
              family.source,
              canonLaserCatalogVerifiedAt,
            ],
          );
          modelRow = one(
            "SELECT id FROM printer_models WHERE lower(brand)='canon' AND lower(model)=lower(?)",
            [fullModel],
          );
        }
        if (!modelRow) continue;
        const modelId = Number(modelRow.id);
        db.run(
          "UPDATE printer_models SET aliases=CASE WHEN trim(aliases)='' THEN ? ELSE aliases || ' | ' || ? END,device_type=CASE WHEN trim(device_type)='' THEN ? ELSE device_type END,color_mode=CASE WHEN trim(color_mode)='' THEN ? ELSE color_mode END,source_url=CASE WHEN trim(source_url)='' THEN ? ELSE source_url END,verified_at=CASE WHEN trim(verified_at)='' THEN ? ELSE verified_at END WHERE id=?",
          [
            aliases,
            aliases,
            deviceType,
            colorMode,
            family.source,
            canonLaserCatalogVerifiedAt,
            modelId,
          ],
        );
        for (const suffix of suffixes) {
          const cartridgeKey = `${family.family}${suffix}`;
          const cartridgeId = canonCartridgeIds.get(cartridgeKey);
          if (cartridgeId)
            canonModelToCartridges.push({
              modelId,
              cartridgeId,
              source: family.source,
            });
        }
      }
    }

    for (const link of canonModelToCartridges) {
      db.run(
        "INSERT OR IGNORE INTO compatibility(cartridge_id,printer_model_id,kind,notes,compatibility_source,created_at,updated_at) VALUES (?,?,'EXACT',?,?,?,?)",
        [
          link.cartridgeId,
          link.modelId,
          "Модель и расходник указаны в официальном каталоге Canon.",
          link.source,
          canonLaserCatalogVerifiedAt,
          canonLaserCatalogVerifiedAt,
        ],
      );
    }
    db.run(
      "INSERT INTO schema_migrations(version) VALUES ('canon-laser-catalog-2026-12-16-v1')",
    );
    db.run("COMMIT");
    persist();
  } catch (e) {
    try {
      db.run("ROLLBACK");
    } catch {}
    throw e;
  }
}

// Second Canon catalogue pass: additional legacy and current laser families.
// This migration is separate so installations that already ran v1 receive only
// the new models and verified consumables, without reseeding existing rows.
const canonLaserExtraCartridges = [
  {
    key: "719",
    model: "719",
    color: "Чёрный",
    article: "3479B002",
    name: "Canon Cartridge 719, чёрный",
    source: "https://www.canon.de/store/toner-cartridge-719/",
    yieldPages: 2100,
  },
  {
    key: "057",
    model: "057",
    color: "Чёрный",
    article: "057-BK",
    name: "Canon Cartridge 057, чёрный",
    source: "https://www.canon.de/store/toner-cartridge-057/",
    yieldPages: 3100,
  },
  {
    key: "719H",
    model: "719H",
    color: "Чёрный",
    article: "719H-BK",
    name: "Canon Cartridge 719H, чёрный, повышенная ёмкость",
    source: "https://www.canon.de/store/i-sensys-mf-416dw-cartridges/",
    yieldPages: null,
  },
  {
    key: "072",
    model: "072",
    color: "Чёрный",
    article: "5647C002",
    name: "Canon Cartridge 072, чёрный",
    source:
      "https://www.canon.de/store/canon-072-schwarz-toner-cartridge/5647C002/",
    yieldPages: 1400,
  },
  {
    key: "072H",
    model: "072H",
    color: "Чёрный",
    article: "5648C002",
    name: "Canon Cartridge 072H, чёрный, повышенная ёмкость",
    source:
      "https://www.canon.de/store/canon-072h-ergiebige-schwarz-toner-cartridge/5648C002/",
    yieldPages: 4100,
  },
  {
    key: "712",
    model: "712",
    color: "Чёрный",
    article: "1870B002",
    name: "Canon Toner-Cartridge 712, чёрный",
    source:
      "https://www.canon.de/store/canon-toner-cartridge-712-schwarz/1870B002/",
    yieldPages: 1500,
  },
  {
    key: "726",
    model: "726",
    color: "Чёрный",
    article: "3483B002",
    name: "Canon Cartridge 726, чёрный",
    source: "https://www.canon.de/store/canon-726-toner-cartridge/3483B002/",
    yieldPages: 2100,
  },
  {
    key: "708",
    model: "708",
    color: "Чёрный",
    article: "0266B002",
    name: "Canon Cartridge 708, чёрный",
    source:
      "https://www.canon.de/store/canon-708-toner-cartridge-schwarz/0266B002/",
    yieldPages: 2500,
  },
  {
    key: "708H",
    model: "708H",
    color: "Чёрный",
    article: "0917B002",
    name: "Canon Cartridge 708H, чёрный, повышенная ёмкость",
    source:
      "https://www.canon.de/store/canon-708h-high-capacity-toner-cartridge-schwarz/0917B002/",
    yieldPages: 6000,
  },
  {
    key: "715",
    model: "715",
    color: "Чёрный",
    article: "1975B002",
    name: "Canon Cartridge 715, чёрный",
    source:
      "https://www.canon.de/store/canon-715-toner-cartridge-schwarz/1975B002/",
    yieldPages: null,
  },
  {
    key: "715H",
    model: "715H",
    color: "Чёрный",
    article: "1976B002",
    name: "Canon Cartridge 715H, чёрный, повышенная ёмкость",
    source:
      "https://www.canon.de/store/canon-715h-high-capacity-toner-cartridge-schwarz/1976B002/",
    yieldPages: 7000,
  },
  {
    key: "039",
    model: "039",
    color: "Чёрный",
    article: "0287C001",
    name: "Canon Cartridge 039, чёрный",
    source: "https://www.canon.de/store/canon-039-toner-cartridge/0287C001/",
    yieldPages: 11000,
  },
  {
    key: "073",
    model: "073",
    color: "Чёрный",
    article: "5724C001",
    name: "Canon Cartridge 073, чёрный",
    source:
      "https://www.canon.de/store/canon-073-tonerpatrone-schwarz/5724C001/",
    yieldPages: 27000,
  },
  {
    key: "041",
    model: "041",
    color: "Чёрный",
    article: "041-BK",
    name: "Canon Cartridge 041BK, чёрный",
    source: "https://www.canon.de/store/toner-cartridge-041/",
    yieldPages: 10000,
  },
  {
    key: "041H",
    model: "041H",
    color: "Чёрный",
    article: "041H-BK",
    name: "Canon Cartridge 041H, чёрный, повышенная ёмкость",
    source: "https://www.canon.de/store/toner-cartridge-041/",
    yieldPages: 20000,
  },
  ...["BK", "C", "M", "Y"].map((suffix) => ({
    key: `045${suffix}`,
    model: `045${suffix}`,
    color:
      suffix === "BK"
        ? "Чёрный"
        : suffix === "C"
          ? "Голубой"
          : suffix === "M"
            ? "Пурпурный"
            : "Жёлтый",
    article: `045-${suffix}`,
    name: `Canon Cartridge 045 ${suffix}`,
    source: "https://www.canon.de/store/toner-cartridge-045/",
    yieldPages: null,
  })),
  ...["BK", "C", "M", "Y"].map((suffix) => ({
    key: `045H${suffix}`,
    model: `045H${suffix}`,
    color:
      suffix === "BK"
        ? "Чёрный"
        : suffix === "C"
          ? "Голубой"
          : suffix === "M"
            ? "Пурпурный"
            : "Жёлтый",
    article: `045H-${suffix}`,
    name: `Canon Cartridge 045H ${suffix}, повышенная ёмкость`,
    source:
      "https://www.canon.de/store/canon-045h-high-capacity-toner-cartridge-schwarz/1246C002/",
    yieldPages: null,
  })),
  ...["BK", "C", "M", "Y"].map((suffix) => ({
    key: `046${suffix}`,
    model: `046${suffix}`,
    color:
      suffix === "BK"
        ? "Чёрный"
        : suffix === "C"
          ? "Голубой"
          : suffix === "M"
            ? "Пурпурный"
            : "Жёлтый",
    article: `046-${suffix}`,
    name: `Canon Cartridge 046 ${suffix}`,
    source: "https://www.canon.de/store/toner-cartridge-046/",
    yieldPages: null,
  })),
  ...["BK", "C", "M", "Y"].map((suffix) => ({
    key: `046H${suffix}`,
    model: `046H${suffix}`,
    color:
      suffix === "BK"
        ? "Чёрный"
        : suffix === "C"
          ? "Голубой"
          : suffix === "M"
            ? "Пурпурный"
            : "Жёлтый",
    article: `046H-${suffix}`,
    name: `Canon Cartridge 046H ${suffix}, повышенная ёмкость`,
    source:
      "https://www.canon.de/store/canon-046h-high-capacity-toner-cartridge-schwarz/1254C002/",
    yieldPages: null,
  })),
  ...["BK", "C", "M", "Y"].map((suffix) => ({
    key: `064${suffix}`,
    model: `064${suffix}`,
    color:
      suffix === "BK"
        ? "Чёрный"
        : suffix === "C"
          ? "Голубой"
          : suffix === "M"
            ? "Пурпурный"
            : "Жёлтый",
    article: `064-${suffix}`,
    name: `Canon Cartridge 064 ${suffix}`,
    source: "https://www.canon.de/store/i-sensys-mf-832cdw-cartridges/",
    yieldPages: null,
  })),
  ...["BK", "C", "M", "Y"].map((suffix) => ({
    key: `064H${suffix}`,
    model: `064H${suffix}`,
    color:
      suffix === "BK"
        ? "Чёрный"
        : suffix === "C"
          ? "Голубой"
          : suffix === "M"
            ? "Пурпурный"
            : "Жёлтый",
    article: `064H-${suffix}`,
    name: `Canon Cartridge 064H ${suffix}, повышенная ёмкость`,
    source: "https://www.canon.de/store/i-sensys-mf-832cdw-cartridges/",
    yieldPages: null,
  })),
  ...["BK", "C", "M", "Y"].map((suffix) => ({
    key: `075${suffix}`,
    model: `075${suffix}`,
    color:
      suffix === "BK"
        ? "Чёрный"
        : suffix === "C"
          ? "Голубой"
          : suffix === "M"
            ? "Пурпурный"
            : "Жёлтый",
    article: `075-${suffix}`,
    name: `Canon Cartridge 075 ${suffix}`,
    source: "https://www.canon.de/store/toner-cartridge-075/",
    yieldPages: null,
  })),
  ...["BK", "C", "M", "Y"].map((suffix) => ({
    key: `711${suffix}`,
    model: `711${suffix}`,
    color:
      suffix === "BK"
        ? "Чёрный"
        : suffix === "C"
          ? "Голубой"
          : suffix === "M"
            ? "Пурпурный"
            : "Жёлтый",
    article: `711-${suffix}`,
    name: `Canon Cartridge 711 ${suffix}`,
    source: "https://www.canon.de/store/toner-cartridge-711/",
    yieldPages: null,
  })),
  ...["BK", "C", "M", "Y"].map((suffix) => ({
    key: `731${suffix}`,
    model: `731${suffix}`,
    color:
      suffix === "BK"
        ? "Чёрный"
        : suffix === "C"
          ? "Голубой"
          : suffix === "M"
            ? "Пурпурный"
            : "Жёлтый",
    article: `731-${suffix}`,
    name: `Canon Cartridge 731 ${suffix}`,
    source: "https://www.canon.de/store/toner-cartridge-731/",
    yieldPages: null,
  })),
  ...["BK", "C", "M", "Y"].map((suffix) => ({
    key: `723${suffix}`,
    model: `723${suffix}`,
    color:
      suffix === "BK"
        ? "Чёрный"
        : suffix === "C"
          ? "Голубой"
          : suffix === "M"
            ? "Пурпурный"
            : "Жёлтый",
    article: `723-${suffix}`,
    name: `Canon Cartridge 723 ${suffix}`,
    source: "https://www.canon.de/store/toner-cartridge-723/",
    yieldPages: null,
  })),
  {
    key: "723H",
    model: "723H",
    color: "Чёрный",
    article: "723H-BK",
    name: "Canon Cartridge 723H, чёрный, повышенная ёмкость",
    source: "https://www.canon.de/store/toner-cartridge-723/",
    yieldPages: 10000,
  },
];

const canonLaserExtraFamilies: Array<{
  family: string;
  prefix?: string;
  source: string;
  color?: boolean;
  models: string[];
}> = [
  {
    family: "712",
    source:
      "https://www.canon.de/store/canon-toner-cartridge-712-schwarz/1870B002/",
    models: ["LBP3010", "LBP3010B", "LBP3100"],
  },
  {
    family: "726",
    source: "https://www.canon.de/store/canon-726-toner-cartridge/3483B002/",
    models: ["LBP6200d", "LBP6230dw"],
  },
  {
    family: "708",
    source:
      "https://www.canon.de/store/canon-708-toner-cartridge-schwarz/0266B002/",
    models: ["LBP3300", "LBP3360"],
  },
  {
    family: "708H",
    source:
      "https://www.canon.de/store/canon-708h-high-capacity-toner-cartridge-schwarz/0917B002/",
    models: ["LBP3300", "LBP3360"],
  },
  {
    family: "715",
    source:
      "https://www.canon.de/store/canon-715-toner-cartridge-schwarz/1975B002/",
    models: ["LBP3310", "LBP3370"],
  },
  {
    family: "715H",
    source:
      "https://www.canon.de/store/canon-715h-high-capacity-toner-cartridge-schwarz/1976B002/",
    models: ["LBP3310", "LBP3370"],
  },
  {
    family: "039",
    source: "https://www.canon.de/store/canon-039-toner-cartridge/0287C001/",
    models: ["LBP351x", "LBP352x"],
  },
  {
    family: "073",
    source:
      "https://www.canon.de/store/canon-073-tonerpatrone-schwarz/5724C001/",
    models: ["LBP361dw"],
  },
  {
    family: "041",
    source: "https://www.canon.de/store/toner-cartridge-041/",
    models: ["LBP312x", "MF522x", "MF525x"],
  },
  {
    family: "041H",
    source: "https://www.canon.de/store/toner-cartridge-041/",
    models: ["LBP312x", "MF522x", "MF525x"],
  },
  {
    family: "045",
    color: true,
    source: "https://www.canon.de/store/toner-cartridge-045/",
    models: ["LBP611Cn", "LBP613Cdw", "MF631Cn", "MF633Cdw", "MF635Cx"],
  },
  {
    family: "045H",
    color: true,
    source:
      "https://www.canon.de/store/canon-045h-high-capacity-toner-cartridge-schwarz/1246C002/",
    models: ["LBP611Cn", "LBP613Cdw", "MF631Cn", "MF633Cdw", "MF635Cx"],
  },
  {
    family: "046",
    color: true,
    source: "https://www.canon.de/store/toner-cartridge-046/",
    models: ["LBP653Cdw", "LBP654Cx", "MF732Cdw", "MF734Cdw", "MF735Cx"],
  },
  {
    family: "046H",
    color: true,
    source:
      "https://www.canon.de/store/canon-046h-high-capacity-toner-cartridge-schwarz/1254C002/",
    models: ["LBP653Cdw", "LBP654Cx", "MF732Cdw", "MF734Cdw", "MF735Cx"],
  },
  {
    family: "064",
    color: true,
    source: "https://www.canon.de/store/i-sensys-mf-832cdw-cartridges/",
    models: ["LBP722Cdw", "MF832Cdw"],
  },
  {
    family: "064H",
    color: true,
    source: "https://www.canon.de/store/i-sensys-mf-832cdw-cartridges/",
    models: ["LBP722Cdw", "MF832Cdw"],
  },
  {
    family: "075",
    color: true,
    source: "https://www.canon.de/store/toner-cartridge-075/",
    models: ["LBP646Cdw", "LBP647Cdw", "MF664Cdw", "MF667Cdw"],
  },
  {
    family: "711",
    color: true,
    source: "https://www.canon.de/store/toner-cartridge-711/",
    models: [
      "LBP5300",
      "LBP5360",
      "MF8450",
      "MF9130",
      "MF9170",
      "MF9220Cdn",
      "MF9280Cdn",
    ],
  },
  {
    family: "731",
    color: true,
    source: "https://www.canon.de/store/toner-cartridge-731/",
    models: [
      "LBP7100Cn",
      "LBP7110Cw",
      "MF623Cn",
      "MF628Cw",
      "MF8230Cn",
      "MF8280Cw",
    ],
  },
  {
    family: "723",
    color: true,
    source: "https://www.canon.de/store/toner-cartridge-723/",
    models: ["LBP7750Cdn"],
  },
  {
    family: "723H",
    source: "https://www.canon.de/store/toner-cartridge-723/",
    models: ["LBP7750Cdn"],
  },
  {
    family: "719",
    source: "https://www.canon.de/store/toner-cartridge-719/",
    models: ["LBP252dw", "MF416dw", "MF419x"],
  },
  {
    family: "719H",
    source: "https://www.canon.de/store/i-sensys-mf-416dw-cartridges/",
    models: ["MF416dw"],
  },
  {
    family: "057",
    source: "https://www.canon.de/store/toner-cartridge-057/",
    models: ["MF446x"],
  },
  {
    family: "072",
    source: "https://www.canon.de/store/toner-cartridge-072/",
    models: ["MF287dw"],
  },
  {
    family: "072H",
    source: "https://www.canon.de/store/toner-cartridge-072/",
    models: ["MF287dw"],
  },
  {
    family: "070",
    source:
      "https://www.canon.de/store/canon-070-schwarz-toner-cartridge/5639C002/",
    models: [
      "LBP243dw",
      "LBP246dw",
      "LBP243dw II",
      "LBP246dw II",
      "MF461dw",
      "MF463dw",
      "MF465dw",
      "MF461dw II",
      "MF463dw II",
      "MF465dw II",
    ],
  },
  {
    family: "070H",
    source:
      "https://www.canon.de/store/canon-070h-ergiebige-schwarz-toner-cartridge/5640C002/",
    models: [
      "LBP243dw",
      "LBP246dw",
      "LBP243dw II",
      "LBP246dw II",
      "MF461dw",
      "MF463dw",
      "MF465dw",
      "MF461dw II",
      "MF463dw II",
      "MF465dw II",
    ],
  },
];

// Canon lists these additional laser/fax/copier models in its official toner
// model finder. They remain selectable, but no cartridge link is guessed where
// an exact family/model pairing was not separately verified.
const canonLaserCatalogueOnlyModels: Array<{
  model: string;
  prefix?: string;
  deviceType: string;
}> = [
  ...[
    "LBP151dw",
    "LBP251dw",
    "LBP253x",
    "LBP5000",
    "LBP5100",
    "LBP6750dn",
    "LBP6780x",
    "LBP710Cx",
    "LBP712Cx",
    "LBP7780Cx",
    "LBP852Cx",
  ].map((model) => ({ model, prefix: "i-SENSYS", deviceType: "Принтер" })),
  ...[
    "MF264dw II",
    "MF267dw II",
    "MF287dw",
    "MF416dw",
    "MF418x",
    "MF419x",
    "MF449x",
    "MF512x",
    "MF515x",
    "MF653Cdw",
    "MF6530",
    "MF6540PL",
    "MF6550",
    "MF6560PL",
    "MF6580PL",
    "MF6680dn",
  ].map((model) => ({ model, prefix: "i-SENSYS", deviceType: "МФУ" })),
  ...["L150", "L170", "L3000", "L3000IP", "L380S", "L390", "L410"].map(
    (model) => ({ model, prefix: "i-SENSYS FAX-", deviceType: "Факс" }),
  ),
  ...[
    "FC100",
    "FC108",
    "FC120",
    "FC128",
    "FC200",
    "FC200S",
    "FC204",
    "FC204S",
    "FC206",
    "FC208",
    "FC210",
    "FC220",
    "FC220S",
    "FC224",
    "FC224S",
    "FC226",
    "FC228",
    "FC230",
    "FC280",
    "FC290",
    "FC310",
    "FC330",
    "FC336",
    "FC530",
  ].map((model) => ({ model, prefix: "i-SENSYS", deviceType: "МФУ" })),
  ...[
    "PC-740",
    "PC-750",
    "PC-760",
    "PC-770",
    "PC-780",
    "PC-860",
    "PC-880",
    "PC-890",
  ].map((model) => ({ model, prefix: "i-SENSYS", deviceType: "МФУ" })),
];

if (
  !one(
    "SELECT version FROM schema_migrations WHERE version='canon-laser-catalog-2026-12-16-v2'",
  )
) {
  db.run("BEGIN");
  try {
    // Correct a few legacy-family display names from the first catalogue pass,
    // retaining previous spellings as searchable aliases.
    const canonNameCorrections: Array<[string, string]> = [
      ...["L100", "L120", "L140", "L160"].map(
        (m) => [`i-SENSYS FAX-${m}`, `FAX-${m}`] as [string, string],
      ),
      ...[
        "L240",
        "L250",
        "L260",
        "L220",
        "L200",
        "L260i",
        "L360",
        "L350",
        "L300",
        "L295",
        "L280",
        "L290",
      ].map((m) => [`FAX ${m}`, `FAX-${m}`] as [string, string]),
      ["i-SENSYS PC-D440", "PC-D440"],
      ["i-SENSYS PC-D450", "PC-D450"],
    ];
    for (const [oldName, newName] of canonNameCorrections) {
      const existing = one(
        "SELECT id,aliases FROM printer_models WHERE lower(brand)='canon' AND lower(model)=lower(?)",
        [oldName],
      );
      const canonical = one(
        "SELECT id FROM printer_models WHERE lower(brand)='canon' AND lower(model)=lower(?)",
        [newName],
      );
      if (existing && !canonical) {
        const aliases = [
          String(existing.aliases || ""),
          oldName,
          newName.replace(/^FAX-/, "FAX "),
        ]
          .filter(Boolean)
          .join(" | ");
        db.run(
          "UPDATE printer_models SET model=?,aliases=?,device_type=CASE WHEN ?='PC-D' THEN 'МФУ' ELSE device_type END WHERE id=?",
          [newName, aliases, newName.slice(0, 4), Number(existing.id)],
        );
      }
    }

    const extraCartridgeIds = new Map<string, number>();
    for (const c of canonLaserExtraCartridges) {
      let found = one("SELECT id FROM cartridges WHERE article_number=?", [
        c.article,
      ]);
      if (!found)
        found = one(
          "SELECT id FROM cartridges WHERE lower(brand)='canon' AND lower(model)=lower(?) AND lower(color)=lower(?)",
          [c.model, c.color],
        );
      if (!found) {
        db.run(
          "INSERT OR IGNORE INTO cartridges(brand,model,color,name,article_number,manufacturer,notes,cartridge_type,yield_pages,source_url,verified_at,compatibility_source) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)",
          [
            "Canon",
            c.model,
            c.color,
            c.name,
            c.article,
            "Canon",
            "Оригинальный тонер Canon; точная серия расходника указана производителем.",
            "Тонер",
            c.yieldPages,
            c.source,
            canonLaserCatalogVerifiedAt,
            c.source,
          ],
        );
        found =
          one("SELECT id FROM cartridges WHERE article_number=?", [
            c.article,
          ]) ||
          one(
            "SELECT id FROM cartridges WHERE lower(brand)='canon' AND lower(model)=lower(?) AND lower(color)=lower(?)",
            [c.model, c.color],
          );
      }
      if (found) {
        extraCartridgeIds.set(c.key, Number(found.id));
        db.run(
          "UPDATE cartridges SET name=CASE WHEN trim(name)='' THEN ? ELSE name END,article_number=CASE WHEN trim(article_number)='' THEN ? ELSE article_number END,manufacturer=CASE WHEN trim(manufacturer)='' THEN 'Canon' ELSE manufacturer END,source_url=CASE WHEN trim(source_url)='' THEN ? ELSE source_url END,verified_at=CASE WHEN trim(verified_at)='' THEN ? ELSE verified_at END,compatibility_source=CASE WHEN trim(compatibility_source)='' THEN ? ELSE compatibility_source END WHERE id=?",
          [
            c.name,
            c.article,
            c.source,
            canonLaserCatalogVerifiedAt,
            c.source,
            Number(found.id),
          ],
        );
      }
    }

    const extraLinks: Array<{
      modelId: number;
      cartridgeId: number;
      source: string;
    }> = [];
    for (const family of canonLaserExtraFamilies) {
      const suffixes = family.color ? ["BK", "C", "M", "Y"] : [""];
      for (const shortModel of family.models) {
        const modelPrefix = family.prefix ?? "i-SENSYS";
        const fullModel = modelPrefix
          ? modelPrefix.endsWith("-")
            ? `${modelPrefix}${shortModel}`
            : `${modelPrefix} ${shortModel}`
          : shortModel;
        const aliases = `${shortModel} | Canon ${shortModel} | ${shortModel.replace(/([A-Z]+)([0-9])/, "$1 $2")} | ${fullModel} | ${fullModel.replace(/\s+/g, "-")}`;
        const isMfp = shortModel.startsWith("MF");
        let modelRow = one(
          "SELECT id FROM printer_models WHERE lower(brand)='canon' AND (lower(model)=lower(?) OR lower(model)=lower(?)) ORDER BY CASE WHEN lower(model)=lower(?) THEN 0 ELSE 1 END LIMIT 1",
          [fullModel, shortModel, fullModel],
        );
        if (!modelRow) {
          db.run(
            "INSERT OR IGNORE INTO printer_models(brand,model,technology,notes,aliases,device_type,color_mode,print_format,source_url,verified_at) VALUES (?,?,?,?,?,?,?,?,?,?)",
            [
              "Canon",
              fullModel,
              "Лазерный",
              "Модель из официального европейского каталога Canon; совместимость расходников подтверждена Canon.",
              aliases,
              isMfp ? "МФУ" : "Принтер",
              family.color ? "Цветной" : "Чёрно-белый",
              "A4",
              family.source,
              canonLaserCatalogVerifiedAt,
            ],
          );
          modelRow = one(
            "SELECT id FROM printer_models WHERE lower(brand)='canon' AND lower(model)=lower(?)",
            [fullModel],
          );
        }
        if (!modelRow) continue;
        const modelId = Number(modelRow.id);
        db.run(
          "UPDATE printer_models SET aliases=CASE WHEN trim(aliases)='' THEN ? ELSE aliases || ' | ' || ? END,device_type=CASE WHEN trim(device_type)='' THEN ? ELSE device_type END,color_mode=CASE WHEN trim(color_mode)='' THEN ? ELSE color_mode END,source_url=CASE WHEN trim(source_url)='' THEN ? ELSE source_url END,verified_at=CASE WHEN trim(verified_at)='' THEN ? ELSE verified_at END WHERE id=?",
          [
            aliases,
            aliases,
            isMfp ? "МФУ" : "Принтер",
            family.color ? "Цветной" : "Чёрно-белый",
            family.source,
            canonLaserCatalogVerifiedAt,
            modelId,
          ],
        );
        for (const suffix of suffixes) {
          const cartridgeId = extraCartridgeIds.get(
            `${family.family}${suffix}`,
          );
          if (cartridgeId)
            extraLinks.push({ modelId, cartridgeId, source: family.source });
        }
      }
    }
    for (const link of extraLinks) {
      db.run(
        "INSERT OR IGNORE INTO compatibility(cartridge_id,printer_model_id,kind,notes,compatibility_source,created_at,updated_at) VALUES (?,?,'EXACT',?,?,?,?)",
        [
          link.cartridgeId,
          link.modelId,
          "Модель и расходник указаны в официальном каталоге Canon.",
          link.source,
          canonLaserCatalogVerifiedAt,
          canonLaserCatalogVerifiedAt,
        ],
      );
    }
    for (const entry of canonLaserCatalogueOnlyModels) {
      const modelPrefix = entry.prefix ?? "i-SENSYS";
      const fullModel = modelPrefix
        ? modelPrefix.endsWith("-")
          ? `${modelPrefix}${entry.model}`
          : `${modelPrefix} ${entry.model}`
        : entry.model;
      const aliases = `${entry.model} | Canon ${entry.model} | ${fullModel} | ${fullModel.replace(/\s+/g, "-")}`;
      let modelRow = one(
        "SELECT id FROM printer_models WHERE lower(brand)='canon' AND (lower(model)=lower(?) OR lower(model)=lower(?)) LIMIT 1",
        [fullModel, entry.model],
      );
      if (!modelRow) {
        db.run(
          "INSERT OR IGNORE INTO printer_models(brand,model,technology,notes,aliases,device_type,color_mode,print_format,source_url,verified_at) VALUES (?,?,?,?,?,?,?,?,?,?)",
          [
            "Canon",
            fullModel,
            "Лазерный",
            "Модель присутствует в официальном селекторе Canon. Точная совместимость расходника пока не добавлена в локальный справочник.",
            aliases,
            entry.deviceType,
            "",
            "A4",
            "https://www.canon.de/store/tinte-toner-nach-druckermodell/",
            canonLaserCatalogVerifiedAt,
          ],
        );
        modelRow = one(
          "SELECT id FROM printer_models WHERE lower(brand)='canon' AND lower(model)=lower(?)",
          [fullModel],
        );
      }
      if (modelRow) {
        db.run(
          "UPDATE printer_models SET aliases=CASE WHEN trim(aliases)='' THEN ? ELSE aliases || ' | ' || ? END,notes=CASE WHEN trim(notes)='' THEN ? ELSE notes END,source_url=CASE WHEN trim(source_url)='' THEN ? ELSE source_url END,verified_at=CASE WHEN trim(verified_at)='' THEN ? ELSE verified_at END WHERE id=?",
          [
            aliases,
            aliases,
            "Модель присутствует в официальном селекторе Canon. Точная совместимость расходника пока не добавлена в локальный справочник.",
            "https://www.canon.de/store/tinte-toner-nach-druckermodell/",
            canonLaserCatalogVerifiedAt,
            Number(modelRow.id),
          ],
        );
      }
    }

    db.run(
      "INSERT INTO schema_migrations(version) VALUES ('canon-laser-catalog-2026-12-16-v2')",
    );
    db.run("COMMIT");
    persist();
  } catch (e) {
    try {
      db.run("ROLLBACK");
    } catch {}
    throw e;
  }
}

// Full Canon EU model selector catalogue. Models are selectable even when a
// one-cartridge compatibility link is not applicable or has not been verified.
// This includes inkjet and photo printers; do not infer ink/tank compatibility.
const canonOfficialModelGroups: Array<{
  prefix?: string;
  technology: string;
  deviceType: string;
  models: string[];
}> = [
  {
    technology: "Лазерный",
    deviceType: "Принтер",
    models: ["LBP800", "LBP810"],
  },
  {
    prefix: "FAX",
    technology: "Струйный",
    deviceType: "Факс",
    models: ["JX200", "JX210P", "JX500", "JX510P"],
  },
  {
    prefix: "FAX-",
    technology: "Лазерный",
    deviceType: "Факс",
    models: ["L380", "L400"],
  },
  {
    prefix: "FAX-",
    technology: "Лазерный",
    deviceType: "Факс",
    models: ["L100", "L120", "L140", "L160"],
  },
  {
    prefix: "i-SENSYS FAX-",
    technology: "Лазерный",
    deviceType: "Факс",
    models: ["L150", "L170", "L3000", "L3000IP", "L380S", "L390", "L410"],
  },
  {
    prefix: "i-SENSYS",
    technology: "Лазерный",
    deviceType: "МФУ",
    models: [
      "FC100",
      "FC108",
      "FC120",
      "FC128",
      "FC200",
      "FC200S",
      "FC204",
      "FC204S",
      "FC206",
      "FC208",
      "FC210",
      "FC220",
      "FC220S",
      "FC224",
      "FC224S",
      "FC226",
      "FC228",
      "FC230",
      "FC280",
      "FC290",
      "FC310",
      "FC330",
      "FC336",
      "FC530",
    ],
  },
  {
    prefix: "i-SENSYS",
    technology: "Лазерный",
    deviceType: "Принтер",
    models: [
      "LBP112",
      "LBP113w",
      "LBP122dw",
      "LBP151dw",
      "LBP162dw",
      "LBP212dw",
      "LBP214dw",
      "LBP215x",
      "LBP223dw",
      "LBP226dw",
      "LBP228x",
      "LBP233dw",
      "LBP236dw",
      "LBP243dw",
      "LBP243dw II",
      "LBP246dw",
      "LBP246dw II",
      "LBP251dw",
      "LBP252dw",
      "LBP253x",
      "LBP2900",
      "LBP2900B",
      "LBP3000",
      "LBP3010",
      "LBP3010B",
      "LBP3100",
      "LBP312x",
      "LBP325x",
      "LBP3300",
      "LBP3310",
      "LBP3360",
      "LBP3370",
      "LBP351x",
      "LBP352x",
      "LBP361dw",
      "LBP5000",
      "LBP5050",
      "LBP5050n",
      "LBP5100",
      "LBP5300",
      "LBP5360",
      "LBP6000",
      "LBP6020",
      "LBP6020B",
      "LBP6030B",
      "LBP6030/B/w",
      "LBP6030w",
      "LBP611Cn",
      "LBP613Cdw",
      "LBP6200d",
      "LBP621Cw",
      "LBP6230dw",
      "LBP623Cdw",
      "LBP631Cw",
      "LBP633Cdw",
      "LBP6300dn",
      "LBP6310dn",
      "LBP646Cdw",
      "LBP647Cdw",
      "LBP653Cdw",
      "LBP654Cx",
      "LBP663Cdw",
      "LBP664Cx",
      "LBP6650dn",
      "LBP6670dn",
      "LBP6680x",
      "LBP673Cdw",
      "LBP673Cdw II",
      "LBP6750dn",
      "LBP6780x",
      "LBP7010C",
      "LBP7018C",
      "LBP7100Cn",
      "LBP710Cx",
      "LBP7110Cw",
      "LBP712Cx",
      "LBP7200Cdn",
      "LBP7210Cdn",
      "LBP722Cdw",
      "LBP7660Cdn",
      "LBP7680Cx",
      "LBP7750Cdn",
      "LBP7780Cx",
      "LBP852Cx",
    ],
  },
  {
    prefix: "i-SENSYS",
    technology: "Лазерный",
    deviceType: "МФУ",
    models: [
      "MF112",
      "MF113w",
      "MF211",
      "MF212w",
      "MF216n",
      "MF217w",
      "MF226dn",
      "MF229dw",
      "MF231",
      "MF232w",
      "MF237w",
      "MF244dw",
      "MF247dw",
      "MF249dw",
      "MF264dw",
      "MF264dw II",
      "MF267dw",
      "MF267dw II",
      "MF269dw",
      "MF272dw",
      "MF275dw",
      "MF287dw",
      "MF3010",
      "MF3220",
      "MF3228",
      "MF4010",
      "MF4018",
      "MF411dw",
      "MF4120",
      "MF4140",
      "MF4150",
      "MF416dw",
      "MF418x",
      "MF419x",
      "MF421dw",
      "MF426dw",
      "MF4270",
      "MF428x",
      "MF429x",
      "MF4320d",
      "MF4330d",
      "MF4340d",
      "MF4350d",
      "MF4370dn",
      "MF4380dn",
      "MF4410",
      "MF4430",
      "MF443dw",
      "MF4450",
      "MF445dw",
      "MF446x",
      "MF449x",
      "MF453dw",
      "MF4550d",
      "MF455dw",
      "MF4570dn",
      "MF4580dn",
      "MF461dw",
      "MF461dw II",
      "MF463dw",
      "MF463dw II",
      "MF465dw",
      "MF465dw II",
      "MF4660PL",
      "MF4690PL",
      "MF4730",
      "MF4750",
      "MF4780w",
      "MF4870dn",
      "MF4890dw",
      "MF512x",
      "MF515x",
      "MF522x",
      "MF525x",
      "MF542x",
      "MF543x",
      "MF552dw",
      "MF553dw",
      "MF5840dn",
      "MF5880dn",
      "MF5940dn",
      "MF5980dw",
      "MF6140dn",
      "MF6180dw",
      "MF623Cn",
      "MF628Cw",
      "MF631Cn",
      "MF633Cdw",
      "MF635Cx",
      "MF641Cw",
      "MF643Cdw",
      "MF645Cx",
      "MF651Cw",
      "MF653Cdw",
      "MF6530",
      "MF6540PL",
      "MF6550",
      "MF655Cdw",
      "MF6560PL",
      "MF657Cdw",
      "MF6580PL",
      "MF664Cdw",
      "MF667Cdw",
      "MF6680dn",
      "MF724Cdw",
      "MF728Cdw",
      "MF729Cx",
      "MF732Cdw",
      "MF734Cdw",
      "MF735Cx",
      "MF742Cdw",
      "MF744Cdw",
      "MF746Cx",
      "MF752Cdw",
      "MF752Cdw II",
      "MF754Cdw",
      "MF754Cdw II",
      "MF8030Cn",
      "MF8040Cn",
      "MF8050Cn",
      "MF8080Cw",
      "MF8230Cn",
      "MF8280Cw",
      "MF832cdw",
      "MF8330Cdn",
      "MF8340Cdn",
      "MF8350Cdn",
      "MF8360Cdn",
      "MF8380Cdw",
      "MF8450",
      "MF8540Cdn",
      "MF8550Cdn",
      "MF8580Cdw",
      "MF9130",
      "MF9170",
      "MF9220Cdn",
      "MF9280Cdn",
    ],
  },
  {
    prefix: "i-SENSYS",
    technology: "Лазерный",
    deviceType: "МФУ",
    models: [
      "PC-740",
      "PC-750",
      "PC-760",
      "PC-770",
      "PC-780",
      "PC-860",
      "PC-880",
      "PC-890",
    ],
  },
  {
    prefix: "Laser Base",
    technology: "Лазерный",
    deviceType: "МФУ",
    models: [
      "MF3110",
      "MF3240",
      "MF5630",
      "MF5650",
      "MF5730",
      "MF5750",
      "MF5770",
    ],
  },
  {
    prefix: "Laser Shot",
    technology: "Лазерный",
    deviceType: "Принтер",
    models: ["LBP1120", "LBP3200"],
  },
  {
    prefix: "PC-",
    technology: "Лазерный",
    deviceType: "МФУ",
    models: ["D320", "D340", "D440", "D450"],
  },
  {
    prefix: "MULTIPASS",
    technology: "Струйный",
    deviceType: "МФУ",
    models: ["L60", "L90"],
  },
  {
    prefix: "MAXIFY",
    technology: "Струйный",
    deviceType: "Принтер/МФУ",
    models: [
      "BX110",
      "GX1040",
      "GX1041",
      "GX1050",
      "GX1051",
      "GX2040",
      "GX2041",
      "GX2050",
      "GX2051",
      "GX3040",
      "GX3050",
      "GX4040",
      "GX4050",
      "GX5040",
      "GX5050",
      "GX5540",
      "GX5550",
      "GX6040",
      "GX6050",
      "GX6140",
      "GX6150",
      "GX6550",
      "GX7040",
      "GX7050",
      "GX7140",
      "GX7150",
      "iB4040",
      "iB4050",
      "iB4140",
      "iB4150",
      "MB2040",
      "MB2050",
      "MB2140",
      "MB2150",
      "MB2155",
      "MB2340",
      "MB2350",
      "MB2740",
      "MB2750",
      "MB2755",
      "MB5040",
      "MB5050",
      "MB5140",
      "MB5150",
      "MB5155",
      "MB5340",
      "MB5350",
      "MB5440",
      "MB5450",
      "MB5455",
    ],
  },
  {
    prefix: "PIXMA",
    technology: "Струйный",
    deviceType: "Принтер/МФУ",
    models: [
      "E204",
      "E304",
      "E404",
      "E414",
      "E464",
      "E474",
      "E484",
      "E3140",
      "E3340",
      "E3440",
      "E4240",
      "G540",
      "G640",
      "G650",
      "G550",
      "G1400",
      "G1410",
      "G1411",
      "G1420",
      "G1430",
      "G1500",
      "G1501",
      "G1510",
      "G1520",
      "G1530",
      "G2400",
      "G2410",
      "G2420",
      "G2430",
      "G2411",
      "G2460",
      "G2470",
      "G2500",
      "G2501",
      "G2510",
      "G2520",
      "G2560",
      "G2570",
      "G3400",
      "G3410",
      "G3411",
      "G3420",
      "G3430",
      "G3460",
      "G3470",
      "G3471",
      "G3472",
      "G3480",
      "G3500",
      "G3501",
      "G3510",
      "G3520",
      "G3560",
      "G3570",
      "G3571",
      "G3572",
      "G3590",
      "G4400",
      "G4410",
      "G4411",
      "G4470",
      "G4500",
      "G4510",
      "G4511",
      "G4570",
      "G5040",
      "G5050",
      "G6040",
      "G6050",
      "G7040",
      "G7050",
      "GM2040",
      "GM2050",
      "GM4040",
      "GM4050",
      "iP90",
      "iP90v",
      "iP100",
      "iP100 wb",
      "iP110",
      "iP110 wb",
      "iP1200",
      "iP1300",
      "iP1600",
      "iP1700",
      "iP1800",
      "iP1900",
      "iP2200",
      "iP2500",
      "iP2600",
      "iP2700",
      "iP2702",
      "iP2840",
      "iP2850",
      "iP3000",
      "iP3300",
      "iP3500",
      "iP3600",
      "iP4000",
      "iP4000R",
      "iP4200",
      "iP4200x",
      "iP4300",
      "iP4500",
      "iP4500x",
      "iP4600",
      "iP4600x",
      "iP4700",
      "iP4840",
      "iP4850",
      "iP4940",
      "iP4950",
      "iP5000",
      "iP5200",
      "iP5200R",
      "iP5300",
      "iP6600D",
      "iP6700D",
      "iP7240",
      "iP7250",
      "iP8500",
      "iP8740",
      "iP8750",
      "iX4000",
      "iX5000",
      "iX6540",
      "iX6550",
      "iX6840",
      "iX6850",
      "iX7000",
      "MG2140",
      "MG2150",
      "MG2240",
      "MG2250",
      "MG2440",
      "MG2450",
      "MG2540",
      "MG2540S",
      "MG2541S",
      "MG2545S",
      "MG2550",
      "MG2550S",
      "MG2551s",
      "MG2555S",
      "MG2556s",
      "MG2940",
      "MG2950",
      "MG3040",
      "MG3050",
      "MG3051",
      "MG3052",
      "MG3053",
      "MG3140",
      "MG3150",
      "MG3240",
      "MG3250",
      "MG3540",
      "MG3550",
      "MG3640",
      "MG3640S",
      "MG3650",
      "MG3650S",
      "MG4140",
      "MG4150",
      "MG4240",
      "MG4250",
      "MG5140",
      "MG5150",
      "MG5240",
      "MG5250",
      "MG5340",
      "MG5350",
      "MG5440",
      "MG5450",
      "MG5540",
      "MG5550",
      "MG5640",
      "MG5650",
      "MG5740",
      "MG5750",
      "MG5751",
      "MG5752",
      "MG5753",
      "MG6140",
      "MG6150",
      "MG6240",
      "MG6250",
      "MG6340",
      "MG6350",
      "MG6440",
      "MG6450",
      "MG6640",
      "MG6650",
      "MG6840",
      "MG6850",
      "MG6851",
      "MG6852",
      "MG6853",
      "MG7140",
      "MG7150",
      "MG7540",
      "MG7550",
      "MG7740",
      "MG7750",
      "MG7751",
      "MG7752",
      "MG7753",
      "MG8140",
      "MG8150",
      "MG8240",
      "MG8250",
      "MP140",
      "MP150",
      "MP160",
      "MP170",
      "MP180",
      "MP190",
      "MP210",
      "MP220",
      "MP230",
      "MP240",
      "MP250",
      "MP252",
      "MP260",
      "MP270",
      "MP272",
      "MP280",
      "MP282",
      "MP450",
      "MP450x",
      "MP460",
      "MP470",
      "MP480",
      "MP490",
      "MP492",
      "MP495",
      "MP499",
      "MP500",
      "MP510",
      "MP520",
      "MP520x",
      "MP530",
      "MP540",
      "MP540x",
      "MP550",
      "MP560",
      "MP600",
      "MP600R",
      "MP610",
      "MP620",
      "MP620B",
      "MP630",
      "MP640",
      "MP750",
      "MP760",
      "MP780",
      "MP800",
      "MP800R",
      "MP810",
      "MP830",
      "MP980",
      "MP990",
      "MX300",
      "MX310",
      "MX320",
      "MX330",
      "MX340",
      "MX350",
      "MX360",
      "MX374",
      "MX375",
      "MX394",
      "MX395",
      "MX410",
      "MX420",
      "MX434",
      "MX435",
      "MX454",
      "MX455",
      "MX474",
      "MX475",
      "MX494",
      "MX495",
      "MX514",
      "MX515",
      "MX524",
      "MX525",
      "MX534",
      "MX535",
      "MX700",
      "MX714",
      "MX715",
      "MX725",
      "MX850",
      "MX860",
      "MX870",
      "MX884",
      "MX885",
      "MX894",
      "MX895",
      "MX924",
      "MX925",
      "PRO-1",
      "PRO-10",
      "PRO-100",
      "PRO-100S",
      "PRO-10S",
      "PRO-200",
      "PRO-200s",
      "PRO-9000",
      "PRO-9000 Mark II",
      "PRO-9500",
      "PRO-9500 Mark II",
      "TR150",
      "TR150 wb",
      "TR3340",
      "TR4450",
      "TR4540",
      "TR4550",
      "TR4551",
      "TR4640",
      "TR4645",
      "TR4650",
      "TR4651",
      "TR4750i",
      "TR4751i",
      "TR4755i",
      "TR4756i",
      "TR7540",
      "TR7550",
      "TR7650",
      "TR8540",
      "TR8550",
      "TS1510",
      "TS204",
      "TS205",
      "TS2510",
      "TS304",
      "TS305",
      "TS3140",
      "TS3150",
      "TS3151",
      "TS3340",
      "TS3350",
      "TS3351",
      "TS3352",
      "TS3355",
      "TS3440",
      "TS3450",
      "TS3451",
      "TS3452",
      "TS3510",
      "TS3550i",
      "TS3551i",
      "TS3640",
      "TS3750i",
      "TS3751i",
      "TS3752i",
      "TS4140i",
      "TS4150i",
      "TS4510",
      "TS5040",
      "TS5050",
      "TS5051",
      "TS5053",
      "TS5055",
      "TS5140",
      "TS5150",
      "TS5151",
      "TS5340",
      "TS5340a",
      "TS5350",
      "TS5350a",
      "TS5350i",
      "TS5351",
      "TS5351a",
      "TS5351i",
      "TS5352",
      "TS5352a",
      "TS5353",
      "TS6040",
      "TS6050",
      "TS6051",
      "TS6052",
      "TS6140",
      "TS6150",
      "TS6151",
      "TS6240",
      "TS6250",
      "TS6251",
      "TS6340",
      "TS6340a",
      "TS6350",
      "TS6350a",
      "TS6351",
      "TS6351a",
      "TS6540i",
      "TS6550i",
      "TS704",
      "TS704a",
      "TS705",
      "TS705a",
      "TS7440",
      "TS7440a",
      "TS7450",
      "TS7450a",
      "TS7450i",
      "TS7451",
      "TS7451a",
      "TS7451i",
      "TS7550i",
      "TS7640i",
      "TS7650i",
      "TS7740i",
      "TS7750",
      "TS7750i",
      "TS8040",
      "TS8050",
      "TS8051",
      "TS8052",
      "TS8053",
      "TS8140",
      "TS8150",
      "TS8151",
      "TS8152",
      "TS8240",
      "TS8250",
      "TS8251",
      "TS8252",
      "TS8340",
      "TS8340a",
      "TS8350",
      "TS8350a",
      "TS8351",
      "TS8351a",
      "TS8352",
      "TS8352a",
      "TS8750",
      "TS8750a",
      "TS8751",
      "TS9040",
      "TS9050",
      "TS9055",
      "TS9140",
      "TS9150",
      "TS9155",
      "TS9540",
      "TS9541C",
      "TS9550",
      "TS9550a",
      "TS9551C",
      "TS9551ca",
    ],
  },
  {
    prefix: "imagePROGRAF",
    technology: "Струйный",
    deviceType: "Фотопринтер/широкоформатный",
    models: [
      "PRO-310",
      "PRO-300",
      "PRO-1000",
      "PRO-1100",
      "PRO-9000",
      "PRO-9000 Mark II",
    ],
  },
  {
    prefix: "SELPHY",
    technology: "Сублимационный",
    deviceType: "Фотопринтер",
    models: [
      "CP1000",
      "CP1200",
      "CP1300",
      "CP1500",
      "CP780",
      "CP790",
      "CP800",
      "CP810",
      "CP820",
      "CP900",
      "CP910",
    ],
  },
  {
    prefix: "SELPHY",
    technology: "Струйный",
    deviceType: "Фотопринтер",
    models: ["DS700", "DS810"],
  },
  {
    prefix: "SELPHY SQUARE",
    technology: "Термопечать ZINK",
    deviceType: "Фотопринтер",
    models: ["QX20", "QX10"],
  },
  {
    prefix: "Zoemini",
    technology: "Термопечать ZINK",
    deviceType: "Фотопринтер",
    models: ["S2", "C", "S", "2", "Mobile Photo Printer"],
  },
];

if (
  !one(
    "SELECT version FROM schema_migrations WHERE version='canon-official-model-selector-2026-12-16-v3'",
  )
) {
  db.run("BEGIN");
  try {
    const canonSelectorUrl =
      "https://www.canon.de/store/tinte-toner-nach-druckermodell/";
    for (const group of canonOfficialModelGroups) {
      for (const shortModel of group.models) {
        const prefix = group.prefix ?? "";
        const fullModel = prefix
          ? prefix.endsWith("-")
            ? `${prefix}${shortModel}`
            : `${prefix} ${shortModel}`
          : shortModel;
        const punctuationAliases =
          shortModel === "LBP800"
            ? ["LBP-800"]
            : shortModel === "LBP810"
              ? ["LBP-810"]
              : [];
        const aliases = [
          ...new Set([
            shortModel,
            `Canon ${shortModel}`,
            fullModel,
            fullModel.replace(/\s+/g, "-"),
            ...punctuationAliases,
          ]),
        ].join(" | ");
        // Match the fully qualified Canon model only: short codes such as
        // PRO-9000 exist in more than one Canon family (PIXMA and imagePROGRAF).
        let modelRow = one(
          "SELECT id FROM printer_models WHERE lower(brand)='canon' AND lower(model)=lower(?) LIMIT 1",
          [fullModel],
        );
        if (!modelRow) {
          db.run(
            "INSERT OR IGNORE INTO printer_models(brand,model,technology,notes,aliases,device_type,color_mode,print_format,source_url,verified_at) VALUES (?,?,?,?,?,?,?,?,?,?)",
            [
              "Canon",
              fullModel,
              group.technology,
              "Модель присутствует в официальном европейском селекторе Canon. Расходники не привязаны автоматически: точная совместимость требует отдельного подтверждения.",
              aliases,
              group.deviceType,
              "",
              "",
              canonSelectorUrl,
              canonLaserCatalogVerifiedAt,
            ],
          );
          modelRow = one(
            "SELECT id FROM printer_models WHERE lower(brand)='canon' AND lower(model)=lower(?)",
            [fullModel],
          );
        }
        if (modelRow) {
          db.run(
            "UPDATE printer_models SET aliases=CASE WHEN trim(aliases)='' THEN ? ELSE aliases || ' | ' || ? END,technology=CASE WHEN trim(technology)='' OR (technology='Лазерный' AND ?<>'Лазерный') THEN ? ELSE technology END,device_type=CASE WHEN trim(device_type)='' THEN ? ELSE device_type END,source_url=CASE WHEN trim(source_url)='' THEN ? ELSE source_url END,verified_at=CASE WHEN trim(verified_at)='' THEN ? ELSE verified_at END WHERE id=?",
            [
              aliases,
              aliases,
              group.technology,
              group.technology,
              group.deviceType,
              canonSelectorUrl,
              canonLaserCatalogVerifiedAt,
              Number(modelRow.id),
            ],
          );
        }
      }
    }
    db.run(
      "INSERT INTO schema_migrations(version) VALUES ('canon-official-model-selector-2026-12-16-v3')",
    );
    db.run("COMMIT");
    persist();
  } catch (e) {
    try {
      db.run("ROLLBACK");
    } catch {}
    throw e;
  }
}

// HP catalogue expansion. Additive migration: never deletes existing models,
// cartridges, compatibility links, printers or their IDs.
const hpCatalogVerifiedAt = "2026-12-17";
const hpSupportCatalogUrl =
  "https://support.hp.com/emea_middle_east-en/document/ish_2405837-1980674-16";
const hpLaserCartridges = [
  {
    key: "59A",
    model: "59A",
    article: "CF259A",
    color: "Чёрный",
    name: "HP 59A (CF259A), чёрный",
    type: "Тонер",
  },
  {
    key: "59X",
    model: "59X",
    article: "CF259X",
    color: "Чёрный",
    name: "HP 59X (CF259X), повышенная ёмкость",
    type: "Тонер",
  },
  {
    key: "12A",
    model: "12A",
    article: "Q2612A",
    color: "Чёрный",
    name: "HP 12A (Q2612A), чёрный",
    type: "Тонер",
  },
  {
    key: "85A",
    model: "85A",
    article: "CE285A",
    color: "Чёрный",
    name: "HP 85A (CE285A), чёрный",
    type: "Тонер",
  },
  {
    key: "78A",
    model: "78A",
    article: "CE278A",
    color: "Чёрный",
    name: "HP 78A (CE278A), чёрный",
    type: "Тонер",
  },
  {
    key: "35A",
    model: "35A",
    article: "CB435A",
    color: "Чёрный",
    name: "HP 35A (CB435A), чёрный",
    type: "Тонер",
  },
  {
    key: "36A",
    model: "36A",
    article: "CB436A",
    color: "Чёрный",
    name: "HP 36A (CB436A), чёрный",
    type: "Тонер",
  },
  {
    key: "92A",
    model: "92A",
    article: "C4092A",
    color: "Чёрный",
    name: "HP 92A (C4092A), чёрный",
    type: "Тонер",
  },
  {
    key: "15A",
    model: "15A",
    article: "C7115A",
    color: "Чёрный",
    name: "HP 15A (C7115A), чёрный",
    type: "Тонер",
  },
  {
    key: "15X",
    model: "15X",
    article: "C7115X",
    color: "Чёрный",
    name: "HP 15X (C7115X), повышенная ёмкость",
    type: "Тонер",
  },
  {
    key: "13A",
    model: "13A",
    article: "Q2613A",
    color: "Чёрный",
    name: "HP 13A (Q2613A), чёрный",
    type: "Тонер",
  },
  {
    key: "96A",
    model: "96A",
    article: "C4096A",
    color: "Чёрный",
    name: "HP 96A (C4096A), чёрный",
    type: "Тонер",
  },
  {
    key: "10A",
    model: "10A",
    article: "Q2610A",
    color: "Чёрный",
    name: "HP 10A (Q2610A), чёрный",
    type: "Тонер",
  },
  {
    key: "11A",
    model: "11A",
    article: "Q6511A",
    color: "Чёрный",
    name: "HP 11A (Q6511A), чёрный",
    type: "Тонер",
  },
  {
    key: "27X",
    model: "27X",
    article: "C4127X",
    color: "Чёрный",
    name: "HP 27X (C4127X), повышенная ёмкость",
    type: "Тонер",
  },
  {
    key: "61X",
    model: "61X",
    article: "C8061X",
    color: "Чёрный",
    name: "HP 61X (C8061X), повышенная ёмкость",
    type: "Тонер",
  },
  {
    key: "38A",
    model: "38A",
    article: "Q1338A",
    color: "Чёрный",
    name: "HP 38A (Q1338A), чёрный",
    type: "Тонер",
  },
  {
    key: "42A",
    model: "42A",
    article: "Q5942A",
    color: "Чёрный",
    name: "HP 42A (Q5942A), чёрный",
    type: "Тонер",
  },
  {
    key: "42X",
    model: "42X",
    article: "Q5942X",
    color: "Чёрный",
    name: "HP 42X (Q5942X), повышенная ёмкость",
    type: "Тонер",
  },
  {
    key: "39A",
    model: "39A",
    article: "Q1339A",
    color: "Чёрный",
    name: "HP 39A (Q1339A), чёрный",
    type: "Тонер",
  },
  {
    key: "45A",
    model: "45A",
    article: "Q5945A",
    color: "Чёрный",
    name: "HP 45A (Q5945A), чёрный",
    type: "Тонер",
  },
  {
    key: "29X",
    model: "29X",
    article: "C4129X",
    color: "Чёрный",
    name: "HP 29X (C4129X), повышенная ёмкость",
    type: "Тонер",
  },
  {
    key: "16A",
    model: "16A",
    article: "Q7516A",
    color: "Чёрный",
    name: "HP 16A (Q7516A), чёрный",
    type: "Тонер",
  },
  {
    key: "09A",
    model: "09A",
    article: "C3909A",
    color: "Чёрный",
    name: "HP 09A (C3909A), чёрный",
    type: "Тонер",
  },
  {
    key: "82X",
    model: "82X",
    article: "C4182X",
    color: "Чёрный",
    name: "HP 82X (C4182X), повышенная ёмкость",
    type: "Тонер",
  },
  {
    key: "43X",
    model: "43X",
    article: "C8543X",
    color: "Чёрный",
    name: "HP 43X (C8543X), повышенная ёмкость",
    type: "Тонер",
  },
  {
    key: "17A",
    model: "17A",
    article: "CF217A",
    color: "Чёрный",
    name: "HP 17A (CF217A), чёрный",
    type: "Тонер",
  },
  {
    key: "79A",
    model: "79A",
    article: "CF279A",
    color: "Чёрный",
    name: "HP 79A (CF279A), чёрный",
    type: "Тонер",
  },
  {
    key: "83X",
    model: "83X",
    article: "CF283X",
    color: "Чёрный",
    name: "HP 83X (CF283X), повышенная ёмкость",
    type: "Тонер",
  },
  {
    key: "18A",
    model: "18A",
    article: "CF218A",
    color: "Чёрный",
    name: "HP 18A (CF218A), чёрный",
    type: "Тонер",
  },
  {
    key: "30A",
    model: "30A",
    article: "CF230A",
    color: "Чёрный",
    name: "HP 30A (CF230A), чёрный",
    type: "Тонер",
  },
  {
    key: "44A",
    model: "44A",
    article: "CF244A",
    color: "Чёрный",
    name: "HP 44A (CF244A), чёрный",
    type: "Тонер",
  },
  {
    key: "83A",
    model: "83A",
    article: "CF283A",
    color: "Чёрный",
    name: "HP 83A (CF283A), чёрный",
    type: "Тонер",
  },
  {
    key: "80A",
    model: "80A",
    article: "CF280A",
    color: "Чёрный",
    name: "HP 80A (CF280A), чёрный",
    type: "Тонер",
  },
  {
    key: "49A",
    model: "49A",
    article: "Q5949A",
    color: "Чёрный",
    name: "HP 49A (Q5949A), чёрный",
    type: "Тонер",
  },
  {
    key: "24A",
    model: "24A",
    article: "Q2624A",
    color: "Чёрный",
    name: "HP 24A (Q2624A), чёрный",
    type: "Тонер",
  },
  {
    key: "103A",
    model: "103A",
    article: "W1103A",
    color: "Чёрный",
    name: "HP 103A Neverstop, набор заправки",
    type: "Тонер",
  },
  {
    key: "106A",
    model: "106A",
    article: "W1106A",
    color: "Чёрный",
    name: "HP 106A (W1106A), чёрный",
    type: "Тонер",
  },
  {
    key: "142A",
    model: "142A",
    article: "W1420A",
    color: "Чёрный",
    name: "HP 142A (W1420A), чёрный",
    type: "Тонер",
  },
  {
    key: "135A",
    model: "135A",
    article: "W1350A",
    color: "Чёрный",
    name: "HP 135A (W1350A), чёрный",
    type: "Тонер",
  },
  {
    key: "153A",
    model: "153A",
    article: "W1530A",
    color: "Чёрный",
    name: "HP 153A LaserJet Tank, набор заправки",
    type: "Тонер",
  },
  {
    key: "125A-BK",
    model: "125A",
    article: "CB540A",
    color: "Чёрный",
    name: "HP 125A (CB540A), чёрный",
    type: "Тонер",
  },
  {
    key: "125A-C",
    model: "125A",
    article: "CB541A",
    color: "Голубой",
    name: "HP 125A (CB541A), голубой",
    type: "Тонер",
  },
  {
    key: "125A-Y",
    model: "125A",
    article: "CB542A",
    color: "Жёлтый",
    name: "HP 125A (CB542A), жёлтый",
    type: "Тонер",
  },
  {
    key: "125A-M",
    model: "125A",
    article: "CB543A",
    color: "Пурпурный",
    name: "HP 125A (CB543A), пурпурный",
    type: "Тонер",
  },
  {
    key: "126A-BK",
    model: "126A",
    article: "CE310A",
    color: "Чёрный",
    name: "HP 126A (CE310A), чёрный",
    type: "Тонер",
  },
  {
    key: "126A-C",
    model: "126A",
    article: "CE311A",
    color: "Голубой",
    name: "HP 126A (CE311A), голубой",
    type: "Тонер",
  },
  {
    key: "126A-Y",
    model: "126A",
    article: "CE312A",
    color: "Жёлтый",
    name: "HP 126A (CE312A), жёлтый",
    type: "Тонер",
  },
  {
    key: "126A-M",
    model: "126A",
    article: "CE313A",
    color: "Пурпурный",
    name: "HP 126A (CE313A), пурпурный",
    type: "Тонер",
  },
  {
    key: "128A-BK",
    model: "128A",
    article: "CE320A",
    color: "Чёрный",
    name: "HP 128A (CE320A), чёрный",
    type: "Тонер",
  },
  {
    key: "128A-C",
    model: "128A",
    article: "CE321A",
    color: "Голубой",
    name: "HP 128A (CE321A), голубой",
    type: "Тонер",
  },
  {
    key: "128A-Y",
    model: "128A",
    article: "CE322A",
    color: "Жёлтый",
    name: "HP 128A (CE322A), жёлтый",
    type: "Тонер",
  },
  {
    key: "128A-M",
    model: "128A",
    article: "CE323A",
    color: "Пурпурный",
    name: "HP 128A (CE323A), пурпурный",
    type: "Тонер",
  },
  {
    key: "130A-BK",
    model: "130A",
    article: "CF350A",
    color: "Чёрный",
    name: "HP 130A (CF350A), чёрный",
    type: "Тонер",
  },
  {
    key: "130A-C",
    model: "130A",
    article: "CF351A",
    color: "Голубой",
    name: "HP 130A (CF351A), голубой",
    type: "Тонер",
  },
  {
    key: "130A-Y",
    model: "130A",
    article: "CF352A",
    color: "Жёлтый",
    name: "HP 130A (CF352A), жёлтый",
    type: "Тонер",
  },
  {
    key: "130A-M",
    model: "130A",
    article: "CF353A",
    color: "Пурпурный",
    name: "HP 130A (CF353A), пурпурный",
    type: "Тонер",
  },
  {
    key: "131A-BK",
    model: "131A",
    article: "CF210A",
    color: "Чёрный",
    name: "HP 131A (CF210A), чёрный",
    type: "Тонер",
  },
  {
    key: "131A-C",
    model: "131A",
    article: "CF211A",
    color: "Голубой",
    name: "HP 131A (CF211A), голубой",
    type: "Тонер",
  },
  {
    key: "131A-Y",
    model: "131A",
    article: "CF212A",
    color: "Жёлтый",
    name: "HP 131A (CF212A), жёлтый",
    type: "Тонер",
  },
  {
    key: "131A-M",
    model: "131A",
    article: "CF213A",
    color: "Пурпурный",
    name: "HP 131A (CF213A), пурпурный",
    type: "Тонер",
  },
  {
    key: "203A-BK",
    model: "203A",
    article: "CF540A",
    color: "Чёрный",
    name: "HP 203A (CF540A), чёрный",
    type: "Тонер",
  },
  {
    key: "203A-C",
    model: "203A",
    article: "CF541A",
    color: "Голубой",
    name: "HP 203A (CF541A), голубой",
    type: "Тонер",
  },
  {
    key: "203A-Y",
    model: "203A",
    article: "CF542A",
    color: "Жёлтый",
    name: "HP 203A (CF542A), жёлтый",
    type: "Тонер",
  },
  {
    key: "203A-M",
    model: "203A",
    article: "CF543A",
    color: "Пурпурный",
    name: "HP 203A (CF543A), пурпурный",
    type: "Тонер",
  },
  {
    key: "205A-BK",
    model: "205A",
    article: "CF530A",
    color: "Чёрный",
    name: "HP 205A (CF530A), чёрный",
    type: "Тонер",
  },
  {
    key: "205A-C",
    model: "205A",
    article: "CF531A",
    color: "Голубой",
    name: "HP 205A (CF531A), голубой",
    type: "Тонер",
  },
  {
    key: "205A-Y",
    model: "205A",
    article: "CF532A",
    color: "Жёлтый",
    name: "HP 205A (CF532A), жёлтый",
    type: "Тонер",
  },
  {
    key: "205A-M",
    model: "205A",
    article: "CF533A",
    color: "Пурпурный",
    name: "HP 205A (CF533A), пурпурный",
    type: "Тонер",
  },
  {
    key: "216A-BK",
    model: "216A",
    article: "W2410A",
    color: "Чёрный",
    name: "HP 216A (W2410A), чёрный",
    type: "Тонер",
  },
  {
    key: "216A-C",
    model: "216A",
    article: "W2411A",
    color: "Голубой",
    name: "HP 216A (W2411A), голубой",
    type: "Тонер",
  },
  {
    key: "216A-Y",
    model: "216A",
    article: "W2412A",
    color: "Жёлтый",
    name: "HP 216A (W2412A), жёлтый",
    type: "Тонер",
  },
  {
    key: "216A-M",
    model: "216A",
    article: "W2413A",
    color: "Пурпурный",
    name: "HP 216A (W2413A), пурпурный",
    type: "Тонер",
  },
  {
    key: "207A-BK",
    model: "207A",
    article: "W2210A",
    color: "Чёрный",
    name: "HP 207A (W2210A), чёрный",
    type: "Тонер",
  },
  {
    key: "207A-C",
    model: "207A",
    article: "W2211A",
    color: "Голубой",
    name: "HP 207A (W2211A), голубой",
    type: "Тонер",
  },
  {
    key: "207A-Y",
    model: "207A",
    article: "W2212A",
    color: "Жёлтый",
    name: "HP 207A (W2212A), жёлтый",
    type: "Тонер",
  },
  {
    key: "207A-M",
    model: "207A",
    article: "W2213A",
    color: "Пурпурный",
    name: "HP 207A (W2213A), пурпурный",
    type: "Тонер",
  },
  {
    key: "305A-BK",
    model: "305A",
    article: "CE410A",
    color: "Чёрный",
    name: "HP 305A (CE410A), чёрный",
    type: "Тонер",
  },
  {
    key: "305A-C",
    model: "305A",
    article: "CE411A",
    color: "Голубой",
    name: "HP 305A (CE411A), голубой",
    type: "Тонер",
  },
  {
    key: "305A-Y",
    model: "305A",
    article: "CE412A",
    color: "Жёлтый",
    name: "HP 305A (CE412A), жёлтый",
    type: "Тонер",
  },
  {
    key: "305A-M",
    model: "305A",
    article: "CE413A",
    color: "Пурпурный",
    name: "HP 305A (CE413A), пурпурный",
    type: "Тонер",
  },
  {
    key: "410A-BK",
    model: "410A",
    article: "CF410A",
    color: "Чёрный",
    name: "HP 410A (CF410A), чёрный",
    type: "Тонер",
  },
  {
    key: "410A-C",
    model: "410A",
    article: "CF411A",
    color: "Голубой",
    name: "HP 410A (CF411A), голубой",
    type: "Тонер",
  },
  {
    key: "410A-Y",
    model: "410A",
    article: "CF412A",
    color: "Жёлтый",
    name: "HP 410A (CF412A), жёлтый",
    type: "Тонер",
  },
  {
    key: "410A-M",
    model: "410A",
    article: "CF413A",
    color: "Пурпурный",
    name: "HP 410A (CF413A), пурпурный",
    type: "Тонер",
  },
  {
    key: "312A-BK",
    model: "312A",
    article: "CF380A",
    color: "Чёрный",
    name: "HP 312A (CF380A), чёрный",
    type: "Тонер",
  },
  {
    key: "312A-C",
    model: "312A",
    article: "CF381A",
    color: "Голубой",
    name: "HP 312A (CF381A), голубой",
    type: "Тонер",
  },
  {
    key: "312A-Y",
    model: "312A",
    article: "CF382A",
    color: "Жёлтый",
    name: "HP 312A (CF382A), жёлтый",
    type: "Тонер",
  },
  {
    key: "312A-M",
    model: "312A",
    article: "CF383A",
    color: "Пурпурный",
    name: "HP 312A (CF383A), пурпурный",
    type: "Тонер",
  },
];

const hpFamilies: Array<{
  prefix: string;
  models: string[];
  cartridges?: string[];
  deviceType?: string;
  technology?: string;
}> = [
  {
    prefix: "LaserJet Pro ",
    models: ["M304a", "M404dn", "M404n", "M404dw"],
    cartridges: ["59A", "59X"],
  },
  { prefix: "LaserJet ", models: ["1000", "1005"], cartridges: ["15A"] },
  {
    prefix: "LaserJet ",
    models: [
      "1010",
      "1012",
      "1015",
      "1018",
      "1020",
      "1020 Plus",
      "1022",
      "1022n",
      "1022nw",
      "1022nxi",
    ],
    cartridges: ["12A"],
  },
  {
    prefix: "LaserJet ",
    models: ["1100", "1100a", "1100axi", "1100se", "1100xi"],
    cartridges: ["92A"],
  },
  { prefix: "LaserJet ", models: ["1150"], cartridges: ["24A"] },
  { prefix: "LaserJet ", models: ["1160", "1160Le"], cartridges: ["49A"] },
  {
    prefix: "LaserJet ",
    models: ["1200", "1200n", "1200se", "1220", "1220se"],
    cartridges: ["15A", "15X"],
  },
  {
    prefix: "LaserJet ",
    models: ["1300", "1300n", "1300xi"],
    cartridges: ["13A"],
  },
  {
    prefix: "LaserJet ",
    models: ["2200", "2200d", "2200dn", "2200dse", "2200dt", "2200dtn"],
    cartridges: ["96A"],
  },
  {
    prefix: "LaserJet ",
    models: ["2300", "2300n", "2300d", "2300dn", "2300dtn", "2300L", "2300ln"],
    cartridges: ["10A"],
  },
  {
    prefix: "LaserJet ",
    models: [
      "2420",
      "2420d",
      "2420dn",
      "2420n",
      "2430",
      "2430dtn",
      "2430n",
      "2430t",
      "2430tn",
    ],
    cartridges: ["11A"],
  },
  {
    prefix: "LaserJet ",
    models: ["3300", "3310", "3320", "3320N", "3330", "3380", "3390"],
    cartridges: ["15A", "15X"],
  },
  {
    prefix: "LaserJet ",
    models: [
      "4000",
      "4000n",
      "4000se",
      "4000t",
      "4000tn",
      "4050",
      "4050n",
      "4050se",
      "4050tn",
    ],
    cartridges: ["27X"],
  },
  {
    prefix: "LaserJet ",
    models: ["4100", "4100dtn", "4100n", "4100t", "4100 MFP", "4101 MFP"],
    cartridges: ["61X"],
  },
  {
    prefix: "LaserJet ",
    models: [
      "4200",
      "4200dtn",
      "4200dtns",
      "4200L",
      "4200Ln",
      "4200Lvn",
      "4200n",
      "4200tn",
    ],
    cartridges: ["38A"],
  },
  {
    prefix: "LaserJet ",
    models: [
      "4240",
      "4240n",
      "4250",
      "4250dtn",
      "4250dtnsl",
      "4250n",
      "4250tn",
      "4350",
      "4350dtn",
      "4350dtnsl",
      "4350n",
      "4350tn",
    ],
    cartridges: ["42A"],
  },
  {
    prefix: "LaserJet ",
    models: ["4300", "4300dtn", "4300dtns", "4300dtnsl", "4300n", "4300tn"],
    cartridges: ["39A"],
  },
  {
    prefix: "LaserJet ",
    models: ["4345 MFP", "4345x MFP", "4345xm MFP", "4345xs MFP"],
    cartridges: ["45A"],
    deviceType: "МФУ",
  },
  {
    prefix: "LaserJet ",
    models: ["5100", "5100dtn", "5100le", "5100se", "5100tn"],
    cartridges: ["29X"],
  },
  {
    prefix: "LaserJet ",
    models: ["5200", "5200dtn", "5200l", "5200lx", "5200n", "5200tn"],
    cartridges: ["16A"],
  },
  { prefix: "LaserJet ", models: ["8000"], cartridges: ["09A"] },
  { prefix: "LaserJet ", models: ["8100", "8150"], cartridges: ["82X"] },
  {
    prefix: "LaserJet ",
    models: [
      "9000",
      "9000dn",
      "9000hnf",
      "9000hns",
      "9000n",
      "9000 MFP",
      "9000L MFP",
      "9040",
      "9040dn",
      "9040n",
      "9040 MFP",
      "9050",
      "9050dn",
      "9050n",
      "9050 MFP",
    ],
    cartridges: ["43X"],
  },
  {
    prefix: "LaserJet ",
    models: ["M1120", "M1120n"],
    cartridges: ["36A"],
    deviceType: "МФУ",
  },
  {
    prefix: "LaserJet ",
    models: ["M1319f"],
    cartridges: ["12A"],
    deviceType: "МФУ",
  },
  {
    prefix: "LaserJet ",
    models: ["P1005", "P1006", "P1007", "P1008", "P1009"],
    cartridges: ["35A"],
  },
  { prefix: "LaserJet ", models: ["P1505", "P1505n"], cartridges: ["36A"] },
  {
    prefix: "LaserJet Pro ",
    models: ["P1102", "P1102s", "P1102w", "P1106", "P1108"],
    cartridges: ["85A"],
  },
  { prefix: "LaserJet Pro ", models: ["P1606dn"], cartridges: ["78A"] },
  {
    prefix: "LaserJet Pro MFP ",
    models: ["M26a", "M26nw"],
    cartridges: ["79A"],
  },
  {
    prefix: "LaserJet Pro MFP ",
    models: ["M28a", "M28w", "M29a", "M29w", "M30a", "M30w", "M31w"],
    cartridges: ["44A"],
  },
  {
    prefix: "LaserJet Pro MFP ",
    models: [
      "M125a",
      "M125nw",
      "M125r",
      "M125ra",
      "M125rnw",
      "M126a",
      "M126nw",
      "M127fn",
      "M127fp",
      "M127fw",
      "M128fn",
      "M128fp",
      "M128fw",
    ],
    cartridges: ["83A"],
  },
  {
    prefix: "LaserJet Pro MFP ",
    models: ["M130a", "M130fn", "M130fw", "M130nw"],
    cartridges: ["17A"],
  },
  {
    prefix: "LaserJet Pro MFP ",
    models: ["M132a", "M132fn", "M132fp", "M132fw", "M132nw", "M132snw"],
    cartridges: ["18A"],
  },
  {
    prefix: "LaserJet Pro MFP ",
    models: ["M225dn", "M225dw", "M225nw", "M225rdn", "M226dn", "M226dw"],
    cartridges: ["83A", "83X"],
  },
  {
    prefix: "LaserJet Pro MFP ",
    models: ["M227fdw", "M227fdn", "M227sdn"],
    cartridges: ["30A"],
  },
  {
    prefix: "LaserJet Pro ",
    models: ["M401dne", "M401dw", "M401n"],
    cartridges: ["80A"],
  },
  {
    prefix: "LaserJet Pro MFP ",
    models: ["M425dn", "M425dw"],
    cartridges: ["80A"],
    deviceType: "МФУ",
  },
  {
    prefix: "LaserJet Pro ",
    models: ["M451dn", "M451dw", "M451nw"],
    cartridges: ["410A-BK"],
    deviceType: "Принтер",
  },
  {
    prefix: "LaserJet Pro ",
    models: ["M15a", "M15w", "M16a", "M17a", "M17w"],
    cartridges: ["44A"],
  },
  {
    prefix: "LaserJet ",
    models: ["M110w", "M110we", "M111a", "M111ca", "M111w", "M111cw"],
    cartridges: ["142A"],
  },
  {
    prefix: "LaserJet MFP ",
    models: [
      "M139w",
      "M139we",
      "M140w",
      "M140we",
      "M141a",
      "M141ca",
      "M141w",
      "M141cw",
    ],
    cartridges: ["142A"],
    deviceType: "МФУ",
  },
  {
    prefix: "LaserJet MFP ",
    models: [
      "M207d",
      "M207dw",
      "M208d",
      "M208dw",
      "M209d",
      "M209dw",
      "M209dwe",
      "M211d",
      "M211dw",
      "M232dw",
      "M232dwc",
      "M233dw",
      "M233sdn",
      "M233sdw",
      "M234d",
      "M234dw",
      "M234dwe",
      "M234sdw",
      "M234sdwe",
      "M234sdn",
      "M234sdne",
      "M235sdw",
      "M236d",
      "M236dw",
      "M236sdw",
    ],
    cartridges: ["135A"],
  },
  {
    prefix: "LaserJet Pro ",
    models: ["3001dw", "3001dwe", "3002dw", "3003dw", "3004dw"],
    cartridges: [],
    deviceType: "Принтер",
  },
  {
    prefix: "LaserJet MFP ",
    models: [
      "M238w",
      "M238wc",
      "M239sdw",
      "M240w",
      "M240sdw",
      "M241sdw",
      "M242dw",
      "M242dwc",
      "M243dw",
      "M243sdw",
      "M246dw",
      "M246sdw",
      "M248d",
      "M248dw",
      "M248sdn",
      "M248sdng",
      "M248sdw",
      "M248sdwg",
    ],
    cartridges: [],
    deviceType: "МФУ",
  },
  {
    prefix: "Neverstop Laser ",
    models: [
      "1000a",
      "1000w",
      "1200a",
      "1200w",
      "1200nw",
      "1200n",
      "1201n",
      "1202w",
      "1202nw",
    ],
    cartridges: ["103A"],
  },
  {
    prefix: "Laser MFP ",
    models: [
      "131a",
      "133pn",
      "135a",
      "135ag",
      "135fnw",
      "135r",
      "135w",
      "135wg",
      "136a",
      "136nw",
      "136w",
      "137fnw",
      "137fwg",
      "138fnw",
      "138p",
      "138pn",
      "138pnw",
    ],
    cartridges: ["106A"],
    deviceType: "МФУ",
  },
  {
    prefix: "LaserJet Tank ",
    models: ["1005", "1600", "2600"],
    cartridges: ["153A"],
  },
  {
    prefix: "Color LaserJet ",
    models: [
      "CP1215",
      "CP1217",
      "CP1514n",
      "CP1515n",
      "CP1518ni",
      "CM1312",
      "CM1312nfi",
    ],
    cartridges: ["125A-BK", "125A-C", "125A-Y", "125A-M"],
  },
  {
    prefix: "Color LaserJet Pro ",
    models: ["CP1025", "CP1025nw", "M175a", "M175nw", "M275"],
    cartridges: ["126A-BK", "126A-C", "126A-Y", "126A-M"],
  },
  {
    prefix: "Color LaserJet Pro MFP ",
    models: ["M176n", "M177fw"],
    cartridges: ["130A-BK", "130A-C", "130A-Y", "130A-M"],
    deviceType: "МФУ",
  },
  {
    prefix: "Color LaserJet Pro ",
    models: ["CP1525n", "CP1525nw"],
    cartridges: ["128A-BK", "128A-C", "128A-Y", "128A-M"],
  },
  {
    prefix: "Color LaserJet Pro ",
    models: ["M251n", "M251nw", "M276n", "M276nw"],
    cartridges: ["131A-BK", "131A-C", "131A-Y", "131A-M"],
  },
  {
    prefix: "Color LaserJet Pro MFP ",
    models: ["M154a", "M154nw", "M181fw", "M180n", "M180nw", "M180fw"],
    cartridges: ["205A-BK", "205A-C", "205A-Y", "205A-M"],
    deviceType: "МФУ",
  },
  {
    prefix: "Color LaserJet Pro MFP ",
    models: ["M155a", "M155nw", "M182nw", "M182n", "M183fw"],
    cartridges: ["216A-BK", "216A-C", "216A-Y", "216A-M"],
    deviceType: "МФУ",
  },
  {
    prefix: "Color LaserJet Pro ",
    models: ["M254dn", "M254dw", "M254nw"],
    cartridges: ["203A-BK", "203A-C", "203A-Y", "203A-M"],
    deviceType: "Принтер",
  },
  {
    prefix: "Color LaserJet Pro MFP ",
    models: ["M280nw", "M281cdw", "M281fdn", "M281fdw"],
    cartridges: ["203A-BK", "203A-C", "203A-Y", "203A-M"],
    deviceType: "МФУ",
  },
  {
    prefix: "Color LaserJet Pro MFP ",
    models: ["M282nw", "M283cdw", "M283fdw", "M283fdn"],
    cartridges: ["207A-BK", "207A-C", "207A-Y", "207A-M"],
    deviceType: "МФУ",
  },
  {
    prefix: "Color LaserJet Pro ",
    models: [
      "M452dn",
      "M452dw",
      "M452nw",
      "M477dn",
      "M477fdn",
      "M477fdw",
      "M477fnw",
    ],
    cartridges: ["410A-BK", "410A-C", "410A-Y", "410A-M"],
  },
  {
    prefix: "Color LaserJet Pro ",
    models: ["M476dn", "M476dw", "M476nw"],
    cartridges: ["312A-BK", "312A-C", "312A-Y", "312A-M"],
    deviceType: "МФУ",
  },
  // Popular HP inkjet families are searchable too. Their consumable code is
  // intentionally left as “Установлен” until the exact regional cartridge is verified.
  {
    prefix: "DeskJet ",
    models: [
      "1050",
      "1050A",
      "1055",
      "1510",
      "1512",
      "1514",
      "2050",
      "2050A",
      "2054A",
      "2510",
      "2512",
      "2540",
      "2542",
      "2544",
      "3000",
      "3050",
      "3050A",
      "3052A",
      "3054A",
      "3055A",
      "3510",
      "3520",
      "3522",
      "3530",
      "3540",
      "3630",
      "3632",
      "3634",
      "3636",
      "3639",
      "3700",
      "3720",
      "3730",
      "3750",
      "3760",
      "3775",
      "4100",
      "4120",
      "4130",
      "4155",
      "4175",
      "4220",
      "4230",
      "4255",
      "4300",
      "4320",
      "4330",
      "4340",
      "5100",
      "5110",
      "5150",
      "5160",
      "5200",
      "5220",
      "5230",
      "5255",
      "6000",
      "6020",
      "6030",
      "6400",
      "6420",
      "6430",
      "6475",
    ],
    cartridges: [],
    technology: "Струйный",
    deviceType: "Принтер/МФУ",
  },
  {
    prefix: "ENVY ",
    models: [
      "4500",
      "4520",
      "5030",
      "5055",
      "5540",
      "5640",
      "5660",
      "6000",
      "6010",
      "6020",
      "6030",
      "6050",
      "6420",
      "6430",
      "6450",
      "6500",
      "6530",
      "7640",
      "7820",
      "8000",
      "8020",
    ],
    cartridges: [],
    technology: "Струйный",
    deviceType: "МФУ",
  },
  {
    prefix: "OfficeJet ",
    models: [
      "3830",
      "4650",
      "5255",
      "5740",
      "6100",
      "6600",
      "6700",
      "6950",
      "6960",
      "6970",
      "8010",
      "8020",
      "8030",
      "8040",
      " Pro 9010",
      " Pro 9020",
      " Pro 8710",
      " Pro 8720",
      " Pro 8730",
      " Pro 7740",
      " Pro 8210",
      " Pro 8216",
      " Pro 8715",
      " Pro 8725",
      " Pro 8740",
    ],
    cartridges: [],
    technology: "Струйный",
    deviceType: "Принтер/МФУ",
  },
  {
    prefix: "Smart Tank ",
    models: [
      "500",
      "510",
      "515",
      "530",
      "533",
      "615",
      "618",
      "670",
      "720",
      "750",
      "760",
      "790",
      "795",
      "6001",
      "6002",
      "7005",
      "7006",
      "7305",
      "7306",
      "7602",
      "7605",
      "7606",
    ],
    cartridges: [],
    technology: "Струйный",
    deviceType: "МФУ",
  },
];

if (
  !one(
    "SELECT version FROM schema_migrations WHERE version='hp-printer-catalog-2026-12-17-v1'",
  )
) {
  db.run("BEGIN");
  try {
    const hpCartridgeIds = new Map<string, number>();
    for (const c of hpLaserCartridges) {
      let found = one("SELECT id FROM cartridges WHERE article_number=?", [
        c.article,
      ]);
      if (!found) {
        db.run(
          "INSERT OR IGNORE INTO cartridges(brand,model,color,name,article_number,manufacturer,notes,cartridge_type,source_url,verified_at,compatibility_source) VALUES (?,?,?,?,?,?,?,?,?,?,?)",
          [
            "HP",
            c.model,
            c.color,
            c.name,
            c.article,
            "HP",
            "Оригинальный расходный материал HP. Для некоторых серий номер зависит от региона продажи принтера.",
            c.type,
            hpSupportCatalogUrl,
            hpCatalogVerifiedAt,
            hpSupportCatalogUrl,
          ],
        );
        found = one("SELECT id FROM cartridges WHERE article_number=?", [
          c.article,
        ]);
      }
      if (found) hpCartridgeIds.set(c.key, Number(found.id));
    }

    const hpCompatibilityLinks: Array<{
      modelId: number;
      cartridgeId: number;
    }> = [];
    for (const family of hpFamilies) {
      for (const suffix of family.models) {
        const fullModel = `${family.prefix}${suffix}`
          .replace(/\s+/g, " ")
          .trim();
        const isMfp =
          /MFP|DeskJet|ENVY|OfficeJet|Smart Tank/i.test(fullModel) ||
          /^LaserJet (?:M1120|M1319)/i.test(fullModel);
        const deviceType = family.deviceType || (isMfp ? "МФУ" : "Принтер");
        const technology = family.technology || "Лазерный";
        const cartridgeKeys = family.cartridges || [];
        const aliases = [
          ...new Set([
            suffix,
            `HP ${suffix}`,
            fullModel,
            fullModel.replace(/\s+/g, "-"),
            fullModel.replace(/\s+/g, ""),
          ]),
        ].join(" | ");
        const verified = cartridgeKeys.length > 0;
        const modelNotes = verified
          ? "Совместимость расходных материалов указана в справочнике HP. Для отдельных серий номер картриджа зависит от региона поставки."
          : "Картридж: Установлен (точный номер пока не подтверждён для европейского региона). Совместимость с другими моделями не заявляется.";
        let modelRow = one(
          "SELECT id FROM printer_models WHERE lower(brand)='hp' AND lower(model)=lower(?)",
          [fullModel],
        );
        if (!modelRow) {
          db.run(
            "INSERT OR IGNORE INTO printer_models(brand,model,technology,notes,aliases,device_type,color_mode,print_format,source_url,verified_at) VALUES (?,?,?,?,?,?,?,?,?,?)",
            [
              "HP",
              fullModel,
              technology,
              modelNotes,
              aliases,
              deviceType,
              "",
              "A4",
              hpSupportCatalogUrl,
              hpCatalogVerifiedAt,
            ],
          );
          modelRow = one(
            "SELECT id FROM printer_models WHERE lower(brand)='hp' AND lower(model)=lower(?)",
            [fullModel],
          );
        }
        if (!modelRow) continue;
        const modelId = Number(modelRow.id);
        db.run(
          "UPDATE printer_models SET aliases=CASE WHEN trim(aliases)='' THEN ? ELSE aliases || ' | ' || ? END,technology=CASE WHEN trim(technology)='' THEN ? ELSE technology END,device_type=CASE WHEN trim(device_type)='' THEN ? ELSE device_type END,notes=CASE WHEN trim(notes)='' THEN ? ELSE notes END,source_url=CASE WHEN trim(source_url)='' THEN ? ELSE source_url END,verified_at=CASE WHEN trim(verified_at)='' THEN ? ELSE verified_at END WHERE id=?",
          [
            aliases,
            aliases,
            technology,
            deviceType,
            modelNotes,
            hpSupportCatalogUrl,
            hpCatalogVerifiedAt,
            modelId,
          ],
        );
        for (const key of cartridgeKeys) {
          const cartridgeId = hpCartridgeIds.get(key);
          if (cartridgeId) hpCompatibilityLinks.push({ modelId, cartridgeId });
        }
      }
    }
    for (const link of hpCompatibilityLinks) {
      db.run(
        "INSERT OR IGNORE INTO compatibility(cartridge_id,printer_model_id,kind,notes,compatibility_source,created_at,updated_at) VALUES (?,?,'EXACT',?,?,?,?)",
        [
          link.cartridgeId,
          link.modelId,
          "Модель и расходник указаны в официальной таблице совместимости HP; для региональных вариантов требуется сверка маркировки.",
          hpSupportCatalogUrl,
          hpCatalogVerifiedAt,
          hpCatalogVerifiedAt,
        ],
      );
    }
    db.run(
      "INSERT INTO schema_migrations(version) VALUES ('hp-printer-catalog-2026-12-17-v1')",
    );
    db.run("COMMIT");
    persist();
  } catch (e) {
    try {
      db.run("ROLLBACK");
    } catch {}
    throw e;
  }
}

// KYOCERA printer catalogue expansion.
// Consumable compatibility is based on the official European Kyocera toner compatibility overview.
const kyoceraCatalogVerifiedAt = "2026-12-17";
const kyoceraCatalogSource =
  "https://www.kyoceradocumentsolutions.de/content/dam/download-center-cf/de/documents/Others/Tonerkompatibilitaet_pdf.download.pdf";
const kyoceraToners = [
  ["TK-1130", "1T02MJ0NLC", "Чёрный"],
  ["TK-1140", "1T02ML0NLC", "Чёрный"],
  ["TK-1150", "1T02RV0NL0", "Чёрный"],
  ["TK-1160", "1T02RY0NL0", "Чёрный"],
  ["TK-1170", "1T02S50NL0", "Чёрный"],
  ["TK-160", "1T02LY0NL0", "Чёрный"],
  ["TK-170", "1T02LZ0NLC", "Чёрный"],
  ["TK-3100", "1T02MS0NL0", "Чёрный"],
  ["TK-3150", "1T02NX0NL0", "Чёрный"],
  ["TK-3160", "1T02T90NLC", "Чёрный"],
  ["TK-3170", "1T02T80NLC", "Чёрный"],
  ["TK-3190", "1T02T60NLC", "Чёрный"],
  ["TK-3200", "1T02X90NL0", "Чёрный"],
  ["TK-3060", "1T02V30NLC", "Чёрный"],
  ["TK-3130", "1T02LV0NL0", "Чёрный"],
  ["TK-6115", "1T02P10NL0", "Чёрный"],
  ["TK-1270", "1T0C140NL0", "Чёрный"],
  ["TK-1310", "1T0C140NL1", "Чёрный"],
  ["TK-3300", "1T0C100NL0", "Чёрный"],
  ["TK-3400", "1T0C0Y0NL0", "Чёрный"],
  ["TK-3410", "1T0C0X0NL0", "Чёрный"],
  ["TK-3430", "1T0C0W0NL0", "Чёрный"],
  ["TK-3440", "1T0C0T0NL0", "Чёрный"],
  ["TK-4105", "1T02NG0NL0", "Чёрный"],
  ["TK-4145", "1T02XR0NL0", "Чёрный"],
  ["TK-435", "1T02KH0NL0", "Чёрный"],
  ["TK-475", "1T02K30NL0", "Чёрный"],
  ["TK-310", "1T02F80NLS", "Чёрный"],
  ["TK-320", "1T02F90NLS", "Чёрный"],
  ["TK-330", "1T02GA0EUC", "Чёрный"],
  ["TK-340", "1T02J00NLS", "Чёрный"],
  ["TK-350", "1T02LX0NLS", "Чёрный"],
  ["TK-360", "1T02J20NLS", "Чёрный"],
  ["TK-130", "1T02HS0EUC", "Чёрный"],
  ["TK-140", "1T02H50EU0", "Чёрный"],
  ["TK-5220C", "1T02R9CNL1", "Голубой"],
  ["TK-5220K", "1T02R90NL1", "Чёрный"],
  ["TK-5220M", "1T02R9BNL1", "Пурпурный"],
  ["TK-5220Y", "1T02R9ANL1", "Жёлтый"],
  ["TK-5230C", "1T02R9CNL0", "Голубой"],
  ["TK-5230K", "1T02R90NL0", "Чёрный"],
  ["TK-5230M", "1T02R9BNL0", "Пурпурный"],
  ["TK-5230Y", "1T02R9ANL0", "Жёлтый"],
  ["TK-5240C", "1T02R7CNL0", "Голубой"],
  ["TK-5240K", "1T02R70NL0", "Чёрный"],
  ["TK-5240M", "1T02R7BNL0", "Пурпурный"],
  ["TK-5240Y", "1T02R7ANL0", "Жёлтый"],
  ["TK-590C", "1T02KVCNL0", "Голубой"],
  ["TK-590K", "1T02KV0NL0", "Чёрный"],
  ["TK-590M", "1T02KVBNL0", "Пурпурный"],
  ["TK-590Y", "1T02KVANL0", "Жёлтый"],
  ["TK-5140C", "1T02NRCNL0", "Голубой"],
  ["TK-5140K", "1T02NR0NL0", "Чёрный"],
  ["TK-5140M", "1T02NRBNL0", "Пурпурный"],
  ["TK-5140Y", "1T02NRANL0", "Жёлтый"],
  ["TK-5150C", "1T02NSCNL0", "Голубой"],
  ["TK-5150K", "1T02NS0NL0", "Чёрный"],
  ["TK-5150M", "1T02NSBNL0", "Пурпурный"],
  ["TK-5150Y", "1T02NSANL0", "Жёлтый"],
  ["TK-5270C", "1T02TVCNL0", "Голубой"],
  ["TK-5270K", "1T02TV0NL0", "Чёрный"],
  ["TK-5270M", "1T02TVBNL0", "Пурпурный"],
  ["TK-5270Y", "1T02TVANL0", "Жёлтый"],
  ["TK-5280C", "1T02TWCNL0", "Голубой"],
  ["TK-5280K", "1T02TW0NL0", "Чёрный"],
  ["TK-5280M", "1T02TWBNL0", "Пурпурный"],
  ["TK-5280Y", "1T02TWANL0", "Жёлтый"],
  ["TK-8115C", "1T02P3CNL0", "Голубой"],
  ["TK-8115K", "1T02P30NL0", "Чёрный"],
  ["TK-8115M", "1T02P3BNL0", "Пурпурный"],
  ["TK-8115Y", "1T02P3ANL0", "Жёлтый"],
  ["TK-5430C", "1T0C0ACNL1", "Голубой"],
  ["TK-5430K", "1T0C0A0NL1", "Чёрный"],
  ["TK-5430M", "1T0C0ABNL1", "Пурпурный"],
  ["TK-5430Y", "1T0C0AANL1", "Жёлтый"],
  ["TK-5440C", "1T0C0ACNL0", "Голубой"],
  ["TK-5440K", "1T0C0A0NL0", "Чёрный"],
  ["TK-5440M", "1T0C0ABNL0", "Пурпурный"],
  ["TK-5440Y", "1T0C0AANL0", "Жёлтый"],
  ["TK-5480C", "1T0C22CNL0", "Голубой"],
  ["TK-5480K", "1T0C220NL0", "Чёрный"],
  ["TK-5480M", "1T0C22BNL0", "Пурпурный"],
  ["TK-5480Y", "1T0C22ANL0", "Жёлтый"],
  ["TK-5490C", "1T0C22CNL1", "Голубой"],
  ["TK-5490K", "1T0C220NL1", "Чёрный"],
  ["TK-5490M", "1T0C22BNL1", "Пурпурный"],
  ["TK-5490Y", "1T0C22ANL1", "Жёлтый"],
  ["TK-5450C", "1T0C0DCNL0", "Голубой"],
  ["TK-5450K", "1T0C0D0NL0", "Чёрный"],
  ["TK-5450M", "1T0C0DBNL0", "Пурпурный"],
  ["TK-5450Y", "1T0C0DANL0", "Жёлтый"],
  ["TK-5370C", "1T02YJCNL0", "Голубой"],
  ["TK-5370K", "1T02YJ0NL0", "Чёрный"],
  ["TK-5370M", "1T02YJBNL0", "Пурпурный"],
  ["TK-5370Y", "1T02YJANL0", "Жёлтый"],
  ["TK-5380C", "1T02Z0CNL0", "Голубой"],
  ["TK-5380K", "1T02Z00NL0", "Чёрный"],
  ["TK-5380M", "1T02Z0BNL0", "Пурпурный"],
  ["TK-5380Y", "1T02Z0ANL0", "Жёлтый"],
  ["TK-1125", "1T02M70NL1", "Чёрный"],
  ["TK-1120", "1T02M30NL0", "Чёрный"],
  ["TK-1115", "1T02M50NL1", "Чёрный"],
  ["TK-1110", "1T02M10NL0", "Чёрный"],
  ["TK-1100", "1T02F10EUC", "Чёрный"],
  ["TK-110", "1T02FV0DE0", "Чёрный"],
  ["TK-110E", "1T02FV0DE1", "Чёрный"],
  ["TK-16", "370PS0KE", "Чёрный"],
  ["TK-16H", "37027016", "Чёрный"],
  ["TK-6", "37027006", "Чёрный"],
  ["TK-30H", "37027030", "Чёрный"],
  ["TK-70", "370AC010", "Чёрный"],
  ["TK-710", "1T02G10EU0", "Чёрный"],
  ["TK-17", "37027017", "Чёрный"],
  ["TK-18", "1T02FM0EU0", "Чёрный"],
  ["TK-120", "1T02G60DE0", "Чёрный"],
  ["TK-25", "37027025", "Чёрный"],
  ["TK-9", "37027009", "Чёрный"],
  ["TK-12", "37027012", "Чёрный"],
  ["TK-20H", "37027020", "Чёрный"],
  ["TK-60", "37027060", "Чёрный"],
  ["TK-50H", "370QA0KX", "Чёрный"],
  ["TK-55", "370QC0KX", "Чёрный"],
  ["TK-65", "370QD0KX", "Чёрный"],
  ["TK-8", "37027008", "Чёрный"],
  ["TK-11", "37027011", "Чёрный"],
  ["TK-3110", "1T02MT0NLS", "Чёрный"],
  ["TD-80C", "370PE5KL", "Голубой"],
  ["TD-80K", "370PE0KL", "Чёрный"],
  ["TD-80M", "370PE4KL", "Пурпурный"],
  ["TD-80Y", "370PE3KL", "Жёлтый"],
  ["TD-81C", "370PF5KL", "Голубой"],
  ["TD-81K", "370PF0KL", "Чёрный"],
  ["TD-81M", "370PF4KL", "Пурпурный"],
  ["TD-81Y", "370PF3KL", "Жёлтый"],
  ["TK-400", "370PA0KL", "Чёрный"],
  ["TK-440", "1T02F70EU0", "Чёрный"],
  ["TK-450", "1T02J50EU0", "Чёрный"],
  ["TK-150C", "1T05JKCNL0", "Голубой"],
  ["TK-150K", "1T05JK0NL0", "Чёрный"],
  ["TK-150M", "1T05JKBNL0", "Пурпурный"],
  ["TK-150Y", "1T05JKANL0", "Жёлтый"],
  ["TK-520C", "1T02HJCEU0", "Голубой"],
  ["TK-520K", "1T02HJ0EU0", "Чёрный"],
  ["TK-520M", "1T02HJBEU0", "Пурпурный"],
  ["TK-520Y", "1T02HJAEU0", "Жёлтый"],
  ["TK-500C", "370PD5KW", "Голубой"],
  ["TK-500K", "370PD0KW", "Чёрный"],
  ["TK-500M", "370PD4KW", "Пурпурный"],
  ["TK-500Y", "370PD3KW", "Жёлтый"],
  ["TK-510C", "1T02F3CEU0", "Голубой"],
  ["TK-510K", "1T02F30EU0", "Чёрный"],
  ["TK-510M", "1T02F3BEU0", "Пурпурный"],
  ["TK-510Y", "1T02F3AEU0", "Жёлтый"],
  ["TK-540C", "1T02HLCEU0", "Голубой"],
  ["TK-540K", "1T02HL0EU0", "Чёрный"],
  ["TK-540M", "1T02HLBEU0", "Пурпурный"],
  ["TK-540Y", "1T02HLAEU0", "Жёлтый"],
  ["TK-550C", "1T02HMCEU0", "Голубой"],
  ["TK-550K", "1T02HM0EU0", "Чёрный"],
  ["TK-550M", "1T02HMBEU0", "Пурпурный"],
  ["TK-550Y", "1T02HMAEU0", "Жёлтый"],
  ["TK-800C", "370PB5KL", "Голубой"],
  ["TK-800K", "370PB0KL", "Чёрный"],
  ["TK-800M", "370PB4KL", "Пурпурный"],
  ["TK-800Y", "370PB3KL", "Жёлтый"],
  ["TK-810C", "370PC5KL", "Голубой"],
  ["TK-810K", "370PC0KL", "Чёрный"],
  ["TK-810M", "370PC4KL", "Пурпурный"],
  ["TK-810Y", "370PC3KL", "Жёлтый"],
  ["TK-820C", "1T02HPCEU0", "Голубой"],
  ["TK-820K", "1T02HP0EU0", "Чёрный"],
  ["TK-820M", "1T02HPBEU0", "Пурпурный"],
  ["TK-820Y", "1T02HPAEU0", "Жёлтый"],
  ["TK-880C", "1T02KACNL0", "Голубой"],
  ["TK-880K", "1T02KA0NL0", "Чёрный"],
  ["TK-880M", "1T02KABNL0", "Пурпурный"],
  ["TK-880Y", "1T02KAANL0", "Жёлтый"],
  ["TK-895C", "1T02K0CNL0", "Голубой"],
  ["TK-895K", "1T02K00NL0", "Чёрный"],
  ["TK-895M", "1T02K0BNL0", "Пурпурный"],
  ["TK-895Y", "1T02K0ANL0", "Жёлтый"],
  ["TK-8600C", "1T02MNCNL0", "Голубой"],
  ["TK-8600K", "1T02MN0NL1", "Чёрный"],
  ["TK-8600M", "1T02MNBNL0", "Пурпурный"],
  ["TK-8600Y", "1T02MNANL0", "Жёлтый"],
  ["TK-865C", "1T02JZCEU0", "Голубой"],
  ["TK-865K", "1T02JZ0EU0", "Чёрный"],
  ["TK-865M", "1T02JZBEU0", "Пурпурный"],
  ["TK-865Y", "1T02JZAEU0", "Жёлтый"],
  ["TK-8315C", "1T02MVCNL0", "Голубой"],
  ["TK-8315K", "1T02MV0NL0", "Чёрный"],
  ["TK-8315M", "1T02MVBNL0", "Пурпурный"],
  ["TK-8315Y", "1T02MVANL0", "Жёлтый"],
  ["TK-8325C", "1T02NPCNL0", "Голубой"],
  ["TK-8325K", "1T02NP0NL0", "Чёрный"],
  ["TK-8325M", "1T02NPBNL0", "Пурпурный"],
  ["TK-8325Y", "1T02NPANL0", "Жёлтый"],
  ["TK-8345C", "1T02L7CNL1", "Голубой"],
  ["TK-8345K", "1T02L70NL0", "Чёрный"],
  ["TK-8345M", "1T02L7BNL1", "Пурпурный"],
  ["TK-8345Y", "1T02L7ANL1", "Жёлтый"],
  ["TK-8365C", "1T02YPCNL0", "Голубой"],
  ["TK-8365K", "1T02YP0NL0", "Чёрный"],
  ["TK-8365M", "1T02YPBNL0", "Пурпурный"],
  ["TK-8365Y", "1T02YPANL0", "Жёлтый"],
  ["TK-8385C", "1T02YPCNL1", "Голубой"],
  ["TK-8385K", "1T02YP0NL1", "Чёрный"],
  ["TK-8385M", "1T02YPBNL1", "Пурпурный"],
  ["TK-8385Y", "1T02YPANL1", "Жёлтый"],
  ["TK-5135C", "1T02PACNL0", "Голубой"],
  ["TK-5135K", "1T02PA0NL0", "Чёрный"],
  ["TK-5135M", "1T02PABNL0", "Пурпурный"],
  ["TK-5135Y", "1T02PAANL0", "Жёлтый"],
  ["TK-5195C", "1T02R4CNL0", "Голубой"],
  ["TK-5195K", "1T02R40NL0", "Чёрный"],
  ["TK-5195M", "1T02R4BNL0", "Пурпурный"],
  ["TK-5195Y", "1T02R4ANL0", "Жёлтый"],
  ["TK-7125", "1T02V70NL0", "Чёрный"],
  ["TK-8305C", "1T02LKCNL0", "Голубой"],
  ["TK-8305K", "1T02LK0NLC", "Чёрный"],
  ["TK-8305M", "1T02LKBNL0", "Пурпурный"],
  ["TK-8305Y", "1T02LKANL0", "Жёлтый"],
  ["TK-8335C", "1T02RLCNL1", "Голубой"],
  ["TK-8335K", "1T02RL0NL0", "Чёрный"],
  ["TK-8335M", "1T02RLBNL1", "Пурпурный"],
  ["TK-8335Y", "1T02RLANL1", "Жёлтый"],
  ["TK-6305", "1T02LH0NL1", "Чёрный"],
  ["TK-7205", "1T02NL0NL0", "Чёрный"],
  ["TK-5305C", "1T02VMCNL0", "Голубой"],
  ["TK-5305K", "1T02VM0NL0", "Чёрный"],
  ["TK-5305M", "1T02VMBNL0", "Пурпурный"],
  ["TK-5305Y", "1T02VMANL0", "Жёлтый"],
  ["TK-5345C", "1T02ZLCNL0", "Голубой"],
  ["TK-5345K", "1T02ZL0NL0", "Чёрный"],
  ["TK-5345M", "1T02ZLBNL0", "Пурпурный"],
  ["TK-5345Y", "1T02ZLANL0", "Жёлтый"],
  ["TK-5205C", "1T02R5CNL0", "Голубой"],
  ["TK-5205K", "1T02R50NL0", "Чёрный"],
  ["TK-5205M", "1T02R5BNL0", "Пурпурный"],
  ["TK-5205Y", "1T02R5ANL0", "Жёлтый"],
  ["TK-6325", "1T02NK0NL0", "Чёрный"],
  ["TK-685", "1T02K50NL0", "Чёрный"],
  ["TK-7105", "1T02P80NL0", "Чёрный"],
  ["TK-855C", "1T02H7CEU0", "Голубой"],
  ["TK-855K", "1T02H70EU0", "Чёрный"],
  ["TK-855M", "1T02H7BEU0", "Пурпурный"],
  ["TK-855Y", "1T02H7AEU0", "Жёлтый"],
  ["TK-8375C", "1T02XDCNL0", "Голубой"],
  ["TK-8375K", "1T02XD0NL0", "Чёрный"],
  ["TK-8375M", "1T02XDBNL0", "Пурпурный"],
  ["TK-8375Y", "1T02XDANL0", "Жёлтый"],
  ["TK-8395C", "1T02XDCNL1", "Голубой"],
  ["TK-8395K", "1T02XD0NL1", "Чёрный"],
  ["TK-8395M", "1T02XDBNL1", "Пурпурный"],
  ["TK-8395Y", "1T02XDANL1", "Жёлтый"],
  ["TK-100", "370PU5KW", "Чёрный"],
  ["TK-410", "370AM010", "Чёрный"],
  ["TK-420", "370AR010", "Чёрный"],
  ["TK-675", "1T02H00EU0", "Чёрный"],
  ["TK-1248", "1T02Y80NL0", "Чёрный"],
  ["TK-715", "1T02GR0EU0", "Чёрный"],
  ["TK-603", "1T02BC0NL0", "Чёрный"],
  ["TK-655", "1T02FB0EU0", "Чёрный"],
  ["TK-815C", "370AN510", "Голубой"],
  ["TK-815K", "370AN010", "Чёрный"],
  ["TK-815M", "370AN410", "Пурпурный"],
  ["TK-815Y", "370AN310", "Жёлтый"],
  ["TK-825C", "1T02FZCEU0", "Голубой"],
  ["TK-825K", "1T02FZ0EU0", "Чёрный"],
  ["TK-825M", "1T02FZBEU0", "Пурпурный"],
  ["TK-825Y", "1T02FZAEU0", "Жёлтый"],
  ["TK-805C", "370AL510", "Голубой"],
  ["TK-805K", "370AL010", "Чёрный"],
  ["TK-805M", "370AL410", "Пурпурный"],
  ["TK-805Y", "370AL310", "Жёлтый"],
  ["Part 1T02A20NL0", "1T02A20NL0", "Чёрный"],
  ["Part 1T02AV0NL0", "1T02AV0NL0", "Чёрный"],
  ["Part 370AB000", "370AB000", "Чёрный"],
  ["Part 37015010", "37015010", "Чёрный"],
  ["Part 37026000", "37026000", "Чёрный"],
  ["Part 5PLPXMSAPKX", "5PLPXMSAPKX", "Голубой"],
  ["Part 5PLPXMTAPKX", "5PLPXMTAPKX", "Чёрный"],
  ["Part 5PLPXMUAPKX", "5PLPXMUAPKX", "Пурпурный"],
  ["Part 5PLPXMVAPKX", "5PLPXMVAPKX", "Жёлтый"],
  ["TK-1250", "1T0C3H0NL0", "Чёрный"],
  ["TK-580C", "1T02KTCNL0", "Голубой"],
  ["TK-580K", "1T02KT0NL0", "Чёрный"],
  ["TK-580M", "1T02KTBNL0", "Пурпурный"],
  ["TK-580Y", "1T02KTANL0", "Жёлтый"],
  ["TK-560C", "1T02HNCEU0", "Голубой"],
  ["TK-560K", "1T02HN0EU0", "Чёрный"],
  ["TK-560M", "1T02HNBEU0", "Пурпурный"],
  ["TK-560Y", "1T02HNAEU0", "Жёлтый"],
  ["TK-570C", "1T02HGCEU0", "Голубой"],
  ["TK-570K", "1T02HG0EU0", "Чёрный"],
  ["TK-570M", "1T02HGBEU0", "Пурпурный"],
  ["TK-570Y", "1T02HGAEU0", "Жёлтый"],
  ["TK-5160C", "1T02NTCNL0", "Голубой"],
  ["TK-5160K", "1T02NT0NL0", "Чёрный"],
  ["TK-5160M", "1T02NTBNL0", "Пурпурный"],
  ["TK-5160Y", "1T02NTANL0", "Жёлтый"],
  ["TK-5290C", "1T02TXCNL0", "Голубой"],
  ["TK-5290K", "1T02TX0NL0", "Чёрный"],
  ["TK-5290M", "1T02TXBNL0", "Пурпурный"],
  ["TK-5290Y", "1T02TXANL0", "Жёлтый"],
  ["TK-1260", "1T0C150NL0", "Чёрный"],
  ["TK-1300", "1T0C150NL1", "Чёрный"],
  ["TK-3420", "1T0C0Y0NL1", "Чёрный"],
  ["TK-5390C", "1T02Z1CNL0", "Голубой"],
  ["TK-5390K", "1T02Z10NL0", "Чёрный"],
  ["TK-5390M", "1T02Z1BNL0", "Пурпурный"],
  ["TK-5390Y", "1T02Z1ANL0", "Жёлтый"],
  ["TK-8800C", "1T02RRCNL1", "Голубой"],
  ["TK-8800K", "1T02RR0NL0", "Чёрный"],
  ["TK-8800M", "1T02RRBNL1", "Пурпурный"],
  ["TK-8800Y", "1T02RRANL1", "Жёлтый"],
  ["TK-7300", "1T02P70NL0", "Чёрный"],
  ["TK-6330", "1T02RS0NL0", "Чёрный"],
  ["TK-7310", "1T02Y40NL0", "Чёрный"],
  ["TK-6860", "1T0C2V0NL0", "Чёрный"],
  ["TK-6880", "1T0C2V0NL1", "Чёрный"],
];
const kyoceraModelRows: Array<{
  model: string;
  toners: string[];
  type?: string;
  technology?: string;
  aliases?: string;
}> = [];
const addKyoceraModels = (
  models: string[],
  toners: string[],
  type = "Принтер",
  technology = "Лазерный",
) => {
  for (const model of models)
    kyoceraModelRows.push({ model, toners, type, technology });
};
// ECOSYS monochrome MFPs and printers from Kyocera's European compatibility overview.
addKyoceraModels(["ECOSYS M2030dn", "ECOSYS M2530dn"], ["TK-1130"], "МФУ");
addKyoceraModels(["ECOSYS M2035dn", "ECOSYS M2535dn"], ["TK-1140"], "МФУ");
addKyoceraModels(
  ["ECOSYS M2040dn", "ECOSYS M2540dn", "ECOSYS M2640idw"],
  ["TK-1170"],
  "МФУ",
);
addKyoceraModels(
  ["ECOSYS M2135dn", "ECOSYS M2635dn", "ECOSYS M2735dw"],
  ["TK-1150"],
  "МФУ",
);
addKyoceraModels(["ECOSYS M3040dn", "ECOSYS M3540dn"], ["TK-3100"], "МФУ");
addKyoceraModels(["ECOSYS M3040idn", "ECOSYS M3540idn"], ["TK-3150"], "МФУ");
addKyoceraModels(
  ["ECOSYS M3145dn", "ECOSYS M3645dn", "ECOSYS M3860idn", "ECOSYS M3860idnf"],
  ["TK-3160"],
  "МФУ",
);
addKyoceraModels(["ECOSYS M3145idn", "ECOSYS M3645idn"], ["TK-3060"], "МФУ");
addKyoceraModels(["ECOSYS M3550idn", "ECOSYS M3560idn"], ["TK-3130"], "МФУ");
addKyoceraModels(
  ["ECOSYS M3655idn", "ECOSYS M3655idn/A", "ECOSYS M3660idn"],
  ["TK-3190"],
  "МФУ",
);
addKyoceraModels(
  ["ECOSYS M3860idn", "ECOSYS M3860idnf"],
  ["TK-3170", "TK-3190", "TK-3200"],
  "МФУ",
);
addKyoceraModels(["ECOSYS M4125idn", "ECOSYS M4132idn"], ["TK-6115"], "МФУ");
addKyoceraModels(
  ["ECOSYS M5521cdn", "ECOSYS M5521cdw"],
  [
    "TK-5220C",
    "TK-5220K",
    "TK-5220M",
    "TK-5220Y",
    "TK-5230C",
    "TK-5230K",
    "TK-5230M",
    "TK-5230Y",
  ],
  "МФУ",
  "Цветной лазерный",
);
addKyoceraModels(
  [
    "ECOSYS M5526cdn",
    "ECOSYS M5526cdn/A",
    "ECOSYS M5526cdw",
    "ECOSYS M5526cdw/A",
  ],
  ["TK-5240C", "TK-5240K", "TK-5240M", "TK-5240Y"],
  "МФУ",
  "Цветной лазерный",
);
addKyoceraModels(
  [
    "ECOSYS M6026cdn",
    "ECOSYS M6026cidn",
    "ECOSYS M6526cdn",
    "ECOSYS M6526cidn",
  ],
  ["TK-590C", "TK-590K", "TK-590M", "TK-590Y"],
  "МФУ",
  "Цветной лазерный",
);
addKyoceraModels(
  ["ECOSYS M6030cdn", "ECOSYS M6530cdn"],
  ["TK-5140C", "TK-5140K", "TK-5140M", "TK-5140Y"],
  "МФУ",
  "Цветной лазерный",
);
addKyoceraModels(
  ["ECOSYS M6035cidn", "ECOSYS M6535cidn"],
  ["TK-5150C", "TK-5150K", "TK-5150M", "TK-5150Y"],
  "МФУ",
  "Цветной лазерный",
);
addKyoceraModels(
  ["ECOSYS M6230cidn", "ECOSYS M6630cidn"],
  ["TK-5270C", "TK-5270K", "TK-5270M", "TK-5270Y"],
  "МФУ",
  "Цветной лазерный",
);
addKyoceraModels(
  ["ECOSYS M6235cidn", "ECOSYS M6635cidn"],
  ["TK-5280C", "TK-5280K", "TK-5280M", "TK-5280Y"],
  "МФУ",
  "Цветной лазерный",
);
addKyoceraModels(
  ["ECOSYS M8124cidn", "ECOSYS M8130cidn"],
  ["TK-8115C", "TK-8115K", "TK-8115M", "TK-8115Y"],
  "МФУ",
  "Цветной лазерный",
);
// Newer ECOSYS MA family.
addKyoceraModels(
  ["ECOSYS MA2100cfx", "ECOSYS MA2100cwfx"],
  [
    "TK-5430C",
    "TK-5430K",
    "TK-5430M",
    "TK-5430Y",
    "TK-5440C",
    "TK-5440K",
    "TK-5440M",
    "TK-5440Y",
  ],
  "МФУ",
  "Цветной лазерный",
);
addKyoceraModels(
  ["ECOSYS MA2101cfx", "ECOSYS MA2101cwfx"],
  [
    "TK-5480C",
    "TK-5480K",
    "TK-5480M",
    "TK-5480Y",
    "TK-5490C",
    "TK-5490K",
    "TK-5490M",
    "TK-5490Y",
  ],
  "МФУ",
  "Цветной лазерный",
);
addKyoceraModels(
  ["ECOSYS MA2600cfx", "ECOSYS MA2600cwx", "ECOSYS MA2600cwfx"],
  ["TK-5450C", "TK-5450K", "TK-5450M", "TK-5450Y"],
  "МФУ",
  "Цветной лазерный",
);
addKyoceraModels(
  ["ECOSYS MA3500cifx", "ECOSYS MA3500cix"],
  ["TK-5370C", "TK-5370K", "TK-5370M", "TK-5370Y"],
  "МФУ",
  "Цветной лазерный",
);
addKyoceraModels(
  ["ECOSYS MA4000x", "ECOSYS MA4000fx", "ECOSYS MA4000wifx"],
  ["TK-1270", "TK-1310"],
  "МФУ",
);
addKyoceraModels(
  ["ECOSYS MA4000cifx", "ECOSYS MA4000cix"],
  ["TK-5380C", "TK-5380K", "TK-5380M", "TK-5380Y"],
  "МФУ",
  "Цветной лазерный",
);
addKyoceraModels(["ECOSYS MA4500fx", "ECOSYS MA4500x"], ["TK-3400"], "МФУ");
addKyoceraModels(["ECOSYS MA4500ifx", "ECOSYS MA4500ix"], ["TK-3300"], "МФУ");
addKyoceraModels(["ECOSYS MA5500ifx"], ["TK-3430"], "МФУ");
addKyoceraModels(["ECOSYS MA6000ifx"], ["TK-3440"], "МФУ");
addKyoceraModels(["ECOSYS MZ3201ix"], ["TK-6860", "TK-6880"], "МФУ");
// ECOSYS printers.
addKyoceraModels(["ECOSYS P2035d"], ["TK-160"]);
addKyoceraModels(["ECOSYS P2135d", "ECOSYS P2135dn"], ["TK-170"]);
addKyoceraModels(["ECOSYS P2235dn", "ECOSYS P2235dw"], ["TK-1150"]);
addKyoceraModels(["ECOSYS P2040dn", "ECOSYS P2040dw"], ["TK-1160"]);
addKyoceraModels(["ECOSYS P3045dn", "ECOSYS P3145dn"], ["TK-3160"]);
addKyoceraModels(["ECOSYS P3050dn"], ["TK-3160", "TK-3170"]);
addKyoceraModels(
  ["ECOSYS P3055dn", "ECOSYS P3155dn"],
  ["TK-3160", "TK-3170", "TK-3190"],
);
addKyoceraModels(["ECOSYS P3060dn"], ["TK-3160", "TK-3170", "TK-3190"]);
addKyoceraModels(["ECOSYS P3150dn"], ["TK-3160", "TK-3170"]);
addKyoceraModels(
  ["ECOSYS P3260dn"],
  ["TK-3160", "TK-3170", "TK-3190", "TK-3200"],
);
// ECOSYS PA series.
addKyoceraModels(
  ["ECOSYS PA2100cx", "ECOSYS PA2100cwx"],
  [
    "TK-5430C",
    "TK-5430K",
    "TK-5430M",
    "TK-5430Y",
    "TK-5440C",
    "TK-5440K",
    "TK-5440M",
    "TK-5440Y",
  ],
  "Принтер",
  "Цветной лазерный",
);
addKyoceraModels(
  ["ECOSYS PA2101cwx", "ECOSYS PA2101cx"],
  [
    "TK-5480C",
    "TK-5480K",
    "TK-5480M",
    "TK-5480Y",
    "TK-5490C",
    "TK-5490K",
    "TK-5490M",
    "TK-5490Y",
  ],
  "Принтер",
  "Цветной лазерный",
);
addKyoceraModels(
  ["ECOSYS PA2600cwx", "ECOSYS PA2600cx"],
  ["TK-5450C", "TK-5450K", "TK-5450M", "TK-5450Y"],
  "Принтер",
  "Цветной лазерный",
);
addKyoceraModels(
  ["ECOSYS PA3500cx"],
  ["TK-5370C", "TK-5370K", "TK-5370M", "TK-5370Y"],
  "Принтер",
  "Цветной лазерный",
);
addKyoceraModels(["ECOSYS PA3500x", "ECOSYS PA3500wx"], ["TK-1250"], "Принтер");
addKyoceraModels(
  ["ECOSYS PA4000cx"],
  ["TK-5380C", "TK-5380K", "TK-5380M", "TK-5380Y"],
  "Принтер",
  "Цветной лазерный",
);
addKyoceraModels(
  ["ECOSYS PA4000x", "ECOSYS PA4000wx"],
  ["TK-1260", "TK-1300"],
  "Принтер",
);
addKyoceraModels(
  ["ECOSYS PA4500cx"],
  ["TK-5390C", "TK-5390K", "TK-5390M", "TK-5390Y"],
  "Принтер",
  "Цветной лазерный",
);
addKyoceraModels(["ECOSYS PA4500x"], ["TK-3400", "TK-3420"]);
addKyoceraModels(["ECOSYS PA5000x"], ["TK-3410"]);
addKyoceraModels(["ECOSYS PA5500x"], ["TK-3430"]);
addKyoceraModels(["ECOSYS PA6000x"], ["TK-3440"]);
// TASKalfa desktop and office systems.
addKyoceraModels(
  ["TASKalfa 1800", "TASKalfa 1801", "TASKalfa 2200", "TASKalfa 2201"],
  ["TK-4105"],
  "МФУ",
);
addKyoceraModels(
  ["TASKalfa 2020", "TASKalfa 2021", "TASKalfa 2320", "TASKalfa 2321"],
  ["TK-4145"],
  "МФУ",
);
addKyoceraModels(
  ["TASKalfa 180", "TASKalfa 181", "TASKalfa 220", "TASKalfa 221"],
  ["TK-435"],
  "МФУ",
);
addKyoceraModels(
  ["TASKalfa 250ci", "TASKalfa 300ci"],
  ["TK-865C", "TK-865K", "TK-865M", "TK-865Y"],
  "МФУ",
  "Цветной лазерный",
);
addKyoceraModels(
  ["TASKalfa 2550ci"],
  ["TK-8315C", "TK-8315K", "TK-8315M", "TK-8315Y"],
  "МФУ",
  "Цветной лазерный",
);
addKyoceraModels(
  ["TASKalfa 2551ci"],
  ["TK-8325C", "TK-8325K", "TK-8325M", "TK-8325Y"],
  "МФУ",
  "Цветной лазерный",
);
addKyoceraModels(
  ["TASKalfa 2552ci", "TASKalfa 2553ci"],
  ["TK-8345C", "TK-8345K", "TK-8345M", "TK-8345Y"],
  "МФУ",
  "Цветной лазерный",
);
addKyoceraModels(
  ["TASKalfa 2554ci"],
  [
    "TK-8365C",
    "TK-8365K",
    "TK-8365M",
    "TK-8365Y",
    "TK-8385C",
    "TK-8385K",
    "TK-8385M",
    "TK-8385Y",
  ],
  "МФУ",
  "Цветной лазерный",
);
addKyoceraModels(
  ["TASKalfa 265ci", "TASKalfa 266ci"],
  ["TK-5135C", "TK-5135K", "TK-5135M", "TK-5135Y"],
  "МФУ",
  "Цветной лазерный",
);
addKyoceraModels(["TASKalfa 3010i", "TASKalfa 3011i"], ["TK-7105"]);
addKyoceraModels(
  ["TASKalfa 3050ci", "TASKalfa 3051ci", "TASKalfa 3550ci", "TASKalfa 3551ci"],
  ["TK-8305C", "TK-8305K", "TK-8305M", "TK-8305Y"],
  "МФУ",
  "Цветной лазерный",
);
addKyoceraModels(
  ["TASKalfa 306ci", "TASKalfa 307ci", "TASKalfa 308ci"],
  ["TK-5195C", "TK-5195K", "TK-5195M", "TK-5195Y"],
  "МФУ",
  "Цветной лазерный",
);
addKyoceraModels(["TASKalfa 3212i"], ["TK-7125"]);
addKyoceraModels(
  ["TASKalfa 3252ci", "TASKalfa 3253ci"],
  ["TK-8335C", "TK-8335K", "TK-8335M", "TK-8335Y"],
  "МФУ",
  "Цветной лазерный",
);
addKyoceraModels(["TASKalfa 3500i", "TASKalfa 3501i"], ["TK-6305"]);
addKyoceraModels(
  ["TASKalfa 350ci", "TASKalfa 351ci"],
  ["TK-5305C", "TK-5305K", "TK-5305M", "TK-5305Y"],
  "МФУ",
  "Цветной лазерный",
);
addKyoceraModels(["TASKalfa 3510i", "TASKalfa 3511i"], ["TK-7205"]);
addKyoceraModels(
  ["TASKalfa 352ci"],
  ["TK-5345C", "TK-5345K", "TK-5345M", "TK-5345Y"],
  "МФУ",
  "Цветной лазерный",
);
addKyoceraModels(
  ["TASKalfa 3554ci"],
  [
    "TK-8375C",
    "TK-8375K",
    "TK-8375M",
    "TK-8375Y",
    "TK-8395C",
    "TK-8395K",
    "TK-8395M",
    "TK-8395Y",
  ],
  "МФУ",
  "Цветной лазерный",
);
addKyoceraModels(
  ["TASKalfa 356ci", "TASKalfa 358ci"],
  ["TK-5205C", "TK-5205K", "TK-5205M", "TK-5205Y"],
  "МФУ",
  "Цветной лазерный",
);
addKyoceraModels(["TASKalfa 4002i"], ["TK-6325"]);
addKyoceraModels(
  ["TASKalfa 400ci"],
  ["TK-855C", "TK-855K", "TK-855M", "TK-855Y"],
  "МФУ",
  "Цветной лазерный",
);
// Older KM and KM-C multifunction systems from the same Kyocera compatibility table.
addKyoceraModels(
  ["MA2001", "MA2001w", "PA2001", "PA2001w"],
  ["TK-1248"],
  "Принтер/МФУ",
);
addKyoceraModels(["KM-1500"], ["TK-100"], "МФУ");
addKyoceraModels(["KM-1505", "KM-1510", "KM-1810"], ["Part 1T02A20NL0"], "МФУ");
addKyoceraModels(["KM-1530", "KM-2030"], ["Part 1T02AV0NL0"], "МФУ");
addKyoceraModels(
  ["KM-1620", "KM-1635", "KM-1650", "KM-2020", "KM-2035", "KM-2050"],
  ["TK-410"],
  "МФУ",
);
addKyoceraModels(
  ["KM-2530", "KM-3035", "KM-3530", "KM-4030", "KM-4035", "KM-5035"],
  ["Part 370AB000"],
  "МФУ",
);
addKyoceraModels(
  ["KM-2540", "KM-2560", "KM-3040", "KM-3060"],
  ["TK-675"],
  "МФУ",
);
addKyoceraModels(["KM-2550"], ["TK-420"], "МФУ");
addKyoceraModels(["KM-3050", "KM-4050", "KM-5050"], ["TK-715"], "МФУ");
addKyoceraModels(["KM-4230", "KM-5230"], ["Part 37015010"], "МФУ");
addKyoceraModels(
  ["KM-4530", "KM-5530", "KM-6330", "KM-7530"],
  ["TK-603"],
  "МФУ",
);
addKyoceraModels(["KM-6030", "KM-8030"], ["TK-655"], "МФУ");
addKyoceraModels(["KM-6230"], ["Part 37026000"], "МФУ");
addKyoceraModels(
  ["KM-C2520", "KM-C2525E", "KM-C3225", "KM-C3232(E)", "KM-C4035E"],
  ["TK-825C", "TK-825K", "TK-825M", "TK-825Y"],
  "МФУ",
  "Цветной лазерный",
);
addKyoceraModels(
  ["KM-C2630"],
  ["TK-815C", "TK-815K", "TK-815M", "TK-815Y"],
  "МФУ",
  "Цветной лазерный",
);
addKyoceraModels(
  ["KM-C830"],
  [
    "Part 5PLPXMSAPKX",
    "Part 5PLPXMTAPKX",
    "Part 5PLPXMUAPKX",
    "Part 5PLPXMVAPKX",
  ],
  "МФУ",
  "Цветной лазерный",
);
addKyoceraModels(
  ["KM-C850"],
  ["TK-805C", "TK-805K", "TK-805M", "TK-805Y"],
  "МФУ",
  "Цветной лазерный",
);
// Older FS laser printers and MFPs, exact European toner kits.
addKyoceraModels(["FS-1000(+)", "FS-1010", "FS-1050"], ["TK-17"]);
addKyoceraModels(["FS-1018MFP", "FS-1020D", "FS-1118MFP"], ["TK-18"], "МФУ");
addKyoceraModels(["FS-1030D"], ["TK-120"]);
addKyoceraModels(["FS-1030MFP", "FS-1030MFP/DP"], ["TK-1130"], "МФУ");
addKyoceraModels(["FS-1035MFP/DP"], ["TK-1140"], "МФУ");
addKyoceraModels(["FS-1200"], ["TK-25"]);
addKyoceraModels(["FS-1500"], ["TK-9"]);
addKyoceraModels(
  ["FS-1550(+)", "FS-1600(+)", "FS-3400(+)", "FS-3600(+)"],
  ["TK-12"],
);
addKyoceraModels(
  ["FS-1700(+)", "FS-1750", "FS-3700(+)", "FS-3750"],
  ["TK-20H"],
);
addKyoceraModels(["FS-1800(+)", "FS-3800"], ["TK-60"]);
addKyoceraModels(["FS-1900"], ["TK-50H"]);
addKyoceraModels(["FS-1920"], ["TK-55"]);
addKyoceraModels(["FS-3820N", "FS-3830N"], ["TK-65"]);
addKyoceraModels(["FS-400"], ["TK-11"]);
addKyoceraModels(["FS-5500"], ["TK-8"]);
addKyoceraModels(
  ["FS-5800C"],
  ["TD-80C", "TD-80K", "TD-80M", "TD-80Y"],
  "Принтер",
  "Цветной лазерный",
);
addKyoceraModels(
  ["FS-5900C"],
  ["TD-81C", "TD-81K", "TD-81M", "TD-81Y"],
  "Принтер",
  "Цветной лазерный",
);
addKyoceraModels(
  ["FS-1028MFP", "FS-1128MFP", "FS-1300D", "FS-1350DN"],
  ["TK-130"],
  "МФУ",
);
addKyoceraModels(["FS-1100"], ["TK-140"]);
addKyoceraModels(["FS-2020D"], ["TK-340"]);
addKyoceraModels(["FS-2000D"], ["TK-310"]);
addKyoceraModels(["FS-3900DN"], ["TK-310", "TK-320"]);
addKyoceraModels(["FS-4000DN"], ["TK-310", "TK-320", "TK-330"]);
addKyoceraModels(["FS-4020DN"], ["TK-360"]);
addKyoceraModels(
  ["FS-3040MFP", "FS-3140MFP", "FS-3540MFP", "FS-3640MFP", "FS-3920DN"],
  ["TK-350"],
  "МФУ",
);
addKyoceraModels(["FS-6020"], ["TK-400"]);
addKyoceraModels(["FS-6950DN"], ["TK-440"]);
addKyoceraModels(["FS-6970DN"], ["TK-450"]);
addKyoceraModels(["FS-9500DN", "FS-9520DN"], ["TK-70"]);
addKyoceraModels(["FS-9530DN"], ["TK-710"]);
addKyoceraModels(
  ["FS-6025MFP", "FS-6030MFP", "FS-6525MFP", "FS-6530MFP"],
  ["TK-475"],
  "МФУ",
);
addKyoceraModels(
  ["FS-C1020MFP(+)"],
  ["TK-150C", "TK-150K", "TK-150M", "TK-150Y"],
  "МФУ",
  "Цветной лазерный",
);
addKyoceraModels(
  [
    "FS-C2026MFP(+)",
    "FS-C2126MFP(+)",
    "FS-C2526MFP",
    "FS-C2626MFP",
    "FS-C5250DN",
  ],
  ["TK-590C", "TK-590K", "TK-590M", "TK-590Y"],
  "МФУ",
  "Цветной лазерный",
);
addKyoceraModels(
  ["FS-C5015N"],
  ["TK-520C", "TK-520K", "TK-520M", "TK-520Y"],
  "Принтер",
  "Цветной лазерный",
);
addKyoceraModels(
  ["FS-C5016N"],
  ["TK-500C", "TK-500K", "TK-500M", "TK-500Y"],
  "Принтер",
  "Цветной лазерный",
);
addKyoceraModels(
  ["FS-C5020N", "FS-C5025N", "FS-C5030N"],
  ["TK-510C", "TK-510K", "TK-510M", "TK-510Y"],
  "Принтер",
  "Цветной лазерный",
);
addKyoceraModels(
  ["FS-C5100DN"],
  ["TK-540C", "TK-540K", "TK-540M", "TK-540Y"],
  "Принтер",
  "Цветной лазерный",
);
addKyoceraModels(
  ["FS-C5150DN"],
  ["TK-580C", "TK-580K", "TK-580M", "TK-580Y"],
  "Принтер",
  "Цветной лазерный",
);
addKyoceraModels(
  ["FS-C5200DN"],
  ["TK-550C", "TK-550K", "TK-550M", "TK-550Y"],
  "Принтер",
  "Цветной лазерный",
);
addKyoceraModels(
  ["FS-C5300DN", "FS-C5350DN"],
  ["TK-560C", "TK-560K", "TK-560M", "TK-560Y"],
  "Принтер",
  "Цветной лазерный",
);
addKyoceraModels(
  ["FS-C5400DN"],
  ["TK-570C", "TK-570K", "TK-570M", "TK-570Y"],
  "Принтер",
  "Цветной лазерный",
);
addKyoceraModels(
  ["FS-C8008N"],
  ["TK-800C", "TK-800K", "TK-800M", "TK-800Y"],
  "Принтер",
  "Цветной лазерный",
);
addKyoceraModels(
  ["FS-C8020MFP", "FS-C8025MFP", "FS-C8520MFP", "FS-C8525MFP"],
  ["TK-895C", "TK-895K", "TK-895M", "TK-895Y"],
  "МФУ",
  "Цветной лазерный",
);
addKyoceraModels(
  ["FS-C8026N"],
  ["TK-810C", "TK-810K", "TK-810M", "TK-810Y"],
  "Принтер",
  "Цветной лазерный",
);
addKyoceraModels(
  ["FS-C8100DN"],
  ["TK-820C", "TK-820K", "TK-820M", "TK-820Y"],
  "Принтер",
  "Цветной лазерный",
);
addKyoceraModels(
  ["FS-C8500DN"],
  ["TK-880C", "TK-880K", "TK-880M", "TK-880Y"],
  "Принтер",
  "Цветной лазерный",
);
addKyoceraModels(
  ["FS-C8600DN"],
  ["TK-8600C", "TK-8600K", "TK-8600M", "TK-8600Y"],
  "Принтер",
  "Цветной лазерный",
);
addKyoceraModels(["FS-1040"], ["TK-1110"]);
addKyoceraModels(
  ["FS-1041", "FS-1220MFP", "FS-1320MFP"],
  ["TK-1115"],
  "Принтер/МФУ",
);
addKyoceraModels(
  ["FS-1060DN", "FS-1025MFP", "FS-1125MFP"],
  ["TK-1120"],
  "Принтер/МФУ",
);
addKyoceraModels(["FS-1061DN", "FS-1325MFP"], ["TK-1125"], "Принтер/МФУ");
addKyoceraModels(
  ["FS-720", "FS-920", "FS-1016MFP", "FS-1116MFP"],
  ["TK-110", "TK-110E"],
  "Принтер/МФУ",
);
addKyoceraModels(["FS-820"], ["TK-110", "TK-110E"]);
addKyoceraModels(["FS-800"], ["TK-16", "TK-16H"]);
addKyoceraModels(["FS-850"], ["TK-6"]);
addKyoceraModels(["FS-9000"], ["TK-30H"]);
addKyoceraModels(["FS-9100DN", "FS-9120DN"], ["TK-70"]);
addKyoceraModels(["FS-9130DN"], ["TK-710"]);
addKyoceraModels(
  ["FS-1110", "FS-1024MFP", "FS-1124MFP"],
  ["TK-1100"],
  "Принтер/МФУ",
);
// Additional ECOSYS models from the official compatibility overview.
addKyoceraModels(["ECOSYS P4040dn"], ["TK-7300"]);
addKyoceraModels(["ECOSYS P4060dn"], ["TK-6330"]);
addKyoceraModels(["ECOSYS P4140dn"], ["TK-7310"]);
addKyoceraModels(
  ["ECOSYS P5021cdn", "ECOSYS P5021cdw"],
  [
    "TK-5220C",
    "TK-5220K",
    "TK-5220M",
    "TK-5220Y",
    "TK-5230C",
    "TK-5230K",
    "TK-5230M",
    "TK-5230Y",
  ],
  "Принтер",
  "Цветной лазерный",
);
addKyoceraModels(
  ["ECOSYS P5026cdn", "ECOSYS P5026cdw"],
  ["TK-5240C", "TK-5240K", "TK-5240M", "TK-5240Y"],
  "Принтер",
  "Цветной лазерный",
);
addKyoceraModels(
  ["ECOSYS P6021cdn"],
  ["TK-580C", "TK-580K", "TK-580M", "TK-580Y"],
  "Принтер",
  "Цветной лазерный",
);
addKyoceraModels(
  ["ECOSYS P6026cdn"],
  ["TK-590C", "TK-590K", "TK-590M", "TK-590Y"],
  "Принтер",
  "Цветной лазерный",
);
addKyoceraModels(
  ["ECOSYS P6030cdn"],
  ["TK-560C", "TK-560K", "TK-560M", "TK-560Y"],
  "Принтер",
  "Цветной лазерный",
);
addKyoceraModels(
  ["ECOSYS P6035cdn"],
  ["TK-5150C", "TK-5150K", "TK-5150M", "TK-5150Y"],
  "Принтер",
  "Цветной лазерный",
);
addKyoceraModels(
  ["ECOSYS P6130cdn"],
  ["TK-5140C", "TK-5140K", "TK-5140M", "TK-5140Y"],
  "Принтер",
  "Цветной лазерный",
);
addKyoceraModels(
  ["ECOSYS P6230cdn"],
  ["TK-5270C", "TK-5270K", "TK-5270M", "TK-5270Y"],
  "Принтер",
  "Цветной лазерный",
);
addKyoceraModels(
  ["ECOSYS P6235cdn"],
  ["TK-5280C", "TK-5280K", "TK-5280M", "TK-5280Y"],
  "Принтер",
  "Цветной лазерный",
);
addKyoceraModels(
  ["ECOSYS P7035cdn"],
  ["TK-570C", "TK-570K", "TK-570M", "TK-570Y"],
  "Принтер",
  "Цветной лазерный",
);
addKyoceraModels(
  ["ECOSYS P7040cdn"],
  ["TK-5160C", "TK-5160K", "TK-5160M", "TK-5160Y"],
  "Принтер",
  "Цветной лазерный",
);
addKyoceraModels(
  ["ECOSYS P7240cdn"],
  ["TK-5290C", "TK-5290K", "TK-5290M", "TK-5290Y"],
  "Принтер",
  "Цветной лазерный",
);
addKyoceraModels(
  ["ECOSYS P8060cdn"],
  ["TK-8800C", "TK-8800K", "TK-8800M", "TK-8800Y"],
  "Принтер",
  "Цветной лазерный",
);
addKyoceraModels(
  ["ECOSYS PA2100cx", "ECOSYS PA2100cwx"],
  [
    "TK-5430C",
    "TK-5430K",
    "TK-5430M",
    "TK-5430Y",
    "TK-5440C",
    "TK-5440K",
    "TK-5440M",
    "TK-5440Y",
  ],
  "Принтер",
  "Цветной лазерный",
);
addKyoceraModels(
  ["ECOSYS PA2101cwx"],
  [
    "TK-5480C",
    "TK-5480K",
    "TK-5480M",
    "TK-5480Y",
    "TK-5490C",
    "TK-5490K",
    "TK-5490M",
    "TK-5490Y",
  ],
  "Принтер",
  "Цветной лазерный",
);
addKyoceraModels(
  ["ECOSYS MA3500x", "ECOSYS MA3500fx", "ECOSYS MA3501wfx"],
  ["TK-1250"],
  "МФУ",
);
addKyoceraModels(["ECOSYS MZ3201ix"], ["TK-6860", "TK-6880"], "МФУ");

// Legacy DC series: official part numbers are used as the consumable identifier.
const kyoceraLegacyParts = [
  ["DC-1001", "37030010"],
  ["DC-112", "37002326"],
  ["DC-113", "37002326"],
  ["DC-114", "37031010"],
  ["DC-1215", "37068010"],
  ["DC-1256", "37068010"],
  ["DC-1260", "37068010"],
  ["DC-1415", "37054010"],
  ["DC-142RE", "37002512"],
  ["DC-1435", "37054010"],
  ["DC-1455", "37054010"],
  ["DC-1460", "37098010"],
  ["DC-1470", "37098010"],
  ["DC-1555", "37057010"],
  ["DC-1556", "37075010"],
  ["DC-1605", "37046010"],
  ["DC-1656", "37046010"],
  ["DC-1657", "37046010"],
  ["DC-1685", "37046010"],
  ["DC-1755", "37084010"],
  ["DC-1855", "37057010"],
  ["DC-1856", "37077010"],
  ["DC-2055", "37037085"],
  ["DC-2105", "37010010"],
  ["DC-211", "37010010"],
  ["DC-213RE", "37010010"],
  ["DC-2155", "37057010"],
  ["DC-2254", "37037085"],
  ["DC-2255", "37037085"],
  ["DC-2285", "37037085"],
  ["DC-2355", "37077010"],
  ["DC-2555", "37040085"],
  ["DC-2556", "37058010"],
  ["DC-2557", "37058010"],
  ["DC-2585", "37040085"],
  ["DC-3055", "37058010"],
  ["DC-3060", "37085008"],
  ["DC-3255", "37040085"],
  ["DC-3285", "37040085"],
  ["DC-3555", "37056010"],
  ["DC-3585", "37056010"],
  ["DC-3755", "37064010"],
  ["DC-3785", "37064010"],
  ["DC-4055", "37033010"],
  ["DC-4056", "37071010"],
  ["DC-4060", "37085008"],
  ["DC-4085", "37033010"],
  ["DC-4555", "37050085"],
  ["DC-4585(F)", "37050085"],
  ["DC-4655", "37061085"],
  ["DC-4685(F)", "37061085"],
  ["DC-5555", "37042010"],
  ["DC-5585(H)", "37042010"],
  ["DC-5590", "37066008"],
  ["DC-5685", "37059010"],
  ["DC-6090", "37066008"],
  ["DC-6500", "37004010"],
  ["DC-7090", "37059010"],
  ["DC-8090", "37076010"],
  ["DC-8095", "37076010"],
  ["DC-8585", "37053008"],
  ["DC-9285", "37053008"],
];

// PANTUM catalogue expansion. Compatibility is taken from Pantum's official consumables catalogue/support pages.
const pantumCatalogVerifiedAt = "2026-12-17";
const pantumCatalogSource = "https://global.pantum.com/consume-material/p-12/";
const pantumConsumables: Array<{
  sku: string;
  color: string;
  kind: string;
  capacity?: string;
  aliases?: string;
}> = [
  { sku: "PA-210EV", color: "Чёрный", kind: "Тонер" },
  { sku: "PB-211", color: "Чёрный", kind: "Тонер" },
  { sku: "PB-211EV", color: "Чёрный", kind: "Тонер" },
  { sku: "PB-211EX", color: "Чёрный", kind: "Тонер" },
  { sku: "PD-219", color: "Чёрный", kind: "Тонер" },
  { sku: "PD-219E", color: "Чёрный", kind: "Тонер" },
  { sku: "RK-219", color: "Чёрный", kind: "Тонер" },
  { sku: "TL-410", color: "Чёрный", kind: "Тонер" },
  { sku: "TL-410H", color: "Чёрный", kind: "Тонер" },
  { sku: "TL-410X", color: "Чёрный", kind: "Тонер" },
  { sku: "TL-410U", color: "Чёрный", kind: "Тонер" },
  { sku: "DL-410", color: "Чёрный", kind: "Фотобарабан" },
  { sku: "TL-411X", color: "Чёрный", kind: "Тонер" },
  { sku: "TN-411X", color: "Чёрный", kind: "Тонер" },
  { sku: "TL-425H", color: "Чёрный", kind: "Тонер" },
  { sku: "TL-425X", color: "Чёрный", kind: "Тонер" },
  { sku: "TL-425U", color: "Чёрный", kind: "Тонер" },
  { sku: "DL-425X", color: "Чёрный", kind: "Фотобарабан" },
  { sku: "TL-5120", color: "Чёрный", kind: "Тонер" },
  { sku: "TL-5120H", color: "Чёрный", kind: "Тонер" },
  { sku: "TL-5120X", color: "Чёрный", kind: "Тонер" },
  { sku: "TL-5120HP", color: "Чёрный", kind: "Тонер" },
  { sku: "TL-5120XP", color: "Чёрный", kind: "Тонер" },
  { sku: "DL-5120", color: "Чёрный", kind: "Фотобарабан" },
  { sku: "TL-*4201", color: "Чёрный", kind: "Тонер" },
  { sku: "TL-*4201H", color: "Чёрный", kind: "Тонер" },
  { sku: "TL-*4201X", color: "Чёрный", kind: "Тонер" },
  { sku: "TL-*4201U", color: "Чёрный", kind: "Тонер" },
  { sku: "DL-*4201", color: "Чёрный", kind: "Фотобарабан" },
  { sku: "CTL-1100C", color: "Голубой", kind: "Тонер" },
  { sku: "CTL-1100M", color: "Пурпурный", kind: "Тонер" },
  { sku: "CTL-1100Y", color: "Жёлтый", kind: "Тонер" },
  { sku: "CTL-1100K", color: "Чёрный", kind: "Тонер" },
  { sku: "CTL-1100HC", color: "Голубой", kind: "Тонер" },
  { sku: "CTL-1100HM", color: "Пурпурный", kind: "Тонер" },
  { sku: "CTL-1100HY", color: "Жёлтый", kind: "Тонер" },
  { sku: "CTL-1100HK", color: "Чёрный", kind: "Тонер" },
  { sku: "CTL-1100XC", color: "Голубой", kind: "Тонер" },
  { sku: "CTL-1100XM", color: "Пурпурный", kind: "Тонер" },
  { sku: "CTL-1100XY", color: "Жёлтый", kind: "Тонер" },
  { sku: "CTL-1100XK", color: "Чёрный", kind: "Тонер" },
  { sku: "CTL-2000C", color: "Голубой", kind: "Тонер" },
  { sku: "CTL-2000M", color: "Пурпурный", kind: "Тонер" },
  { sku: "CTL-2000Y", color: "Жёлтый", kind: "Тонер" },
  { sku: "CTL-2000K", color: "Чёрный", kind: "Тонер" },
  { sku: "CTL-2000HC", color: "Голубой", kind: "Тонер" },
  { sku: "CTL-2000HM", color: "Пурпурный", kind: "Тонер" },
  { sku: "CTL-2000HY", color: "Жёлтый", kind: "Тонер" },
  { sku: "CTL-2000HK", color: "Чёрный", kind: "Тонер" },
  {
    sku: "CWT-2000",
    color: "Отработанный тонер",
    kind: "Контейнер отработанного тонера",
  },
  { sku: "PF-270B", color: "—", kind: "Узел подачи бумаги" },
  { sku: "TL-*5220", color: "Чёрный", kind: "Тонер" },
  { sku: "TL-*5220H", color: "Чёрный", kind: "Тонер" },
  { sku: "TL-*5220X", color: "Чёрный", kind: "Тонер" },
  { sku: "DL-*5220", color: "Чёрный", kind: "Фотобарабан" },
  { sku: "TL-*5225", color: "Чёрный", kind: "Тонер" },
  { sku: "TL-*5225H", color: "Чёрный", kind: "Тонер" },
  { sku: "TL-*5225X", color: "Чёрный", kind: "Тонер" },
  { sku: "DL-*5225", color: "Чёрный", kind: "Фотобарабан" },
  { sku: "CTL-2300C", color: "Голубой", kind: "Тонер" },
  { sku: "CTL-2300M", color: "Пурпурный", kind: "Тонер" },
  { sku: "CTL-2300Y", color: "Жёлтый", kind: "Тонер" },
  { sku: "CTL-2300K", color: "Чёрный", kind: "Тонер" },
  { sku: "CTL-2300HC", color: "Голубой", kind: "Тонер" },
  { sku: "CTL-2300HM", color: "Пурпурный", kind: "Тонер" },
  { sku: "CTL-2300HY", color: "Жёлтый", kind: "Тонер" },
  { sku: "CTL-2300HK", color: "Чёрный", kind: "Тонер" },
  {
    sku: "CWT-2100",
    color: "Отработанный тонер",
    kind: "Контейнер отработанного тонера",
  },
  {
    sku: "CWT-2600",
    color: "Отработанный тонер",
    kind: "Контейнер отработанного тонера",
  },
  { sku: "CDO-2600 Color", color: "Цветной", kind: "Фотобарабан" },
  { sku: "CDO-2600 Black", color: "Чёрный", kind: "Фотобарабан" },
  {
    sku: "CWT-2800",
    color: "Отработанный тонер",
    kind: "Контейнер отработанного тонера",
  },
  { sku: "CTL-A2800C", color: "Голубой", kind: "Тонер" },
  { sku: "CTL-A2800M", color: "Пурпурный", kind: "Тонер" },
  { sku: "CTL-A2800Y", color: "Жёлтый", kind: "Тонер" },
  { sku: "CTL-A2800K", color: "Чёрный", kind: "Тонер" },
  { sku: "CTL-A2800HC", color: "Голубой", kind: "Тонер" },
  { sku: "CTL-A2800HM", color: "Пурпурный", kind: "Тонер" },
  { sku: "CTL-A2800HY", color: "Жёлтый", kind: "Тонер" },
  { sku: "CTL-A2800HK", color: "Чёрный", kind: "Тонер" },
  { sku: "TL-A2310H", color: "Чёрный", kind: "Тонер" },
  { sku: "TL-5120P", color: "Чёрный", kind: "Фотобарабан" },
];
const pantumModelRows: Array<{
  model: string;
  consumables: string[];
  type?: string;
  technology?: string;
  colorMode?: string;
  format?: string;
}> = [];
const addPantumModels = (
  models: string[],
  consumables: string[],
  type = "Принтер",
  technology = "Лазерный",
  colorMode = "Чёрно-белый",
  format = "A4",
) => {
  for (const model of models)
    pantumModelRows.push({
      model,
      consumables,
      type,
      technology,
      colorMode,
      format,
    });
};
// Entry-level P-series: official PB-211 family.
addPantumModels(
  ["P2200", "P2500", "P2500W", "P2502W", "P2511W", "P2516"],
  ["PB-211", "PB-211EV", "PB-211EX"],
);
addPantumModels(
  ["P2500", "P2500W", "M6500", "M6500W", "M6550NW", "M6600NW"],
  ["PA-210EV"],
  "Принтер/МФУ",
);
addPantumModels(
  [
    "M6500",
    "M6500N",
    "M6500W",
    "M6500NW",
    "M6550",
    "M6550N",
    "M6550W",
    "M6550NW",
    "M6600",
    "M6600W",
    "M6600NW",
  ],
  ["PB-211", "PB-211EV", "PB-211EX"],
  "МФУ",
);
// PD-219 family: deliberately separate from PB-211; similar-looking model numbers are not merged.
addPantumModels(["P2509", "P2509W"], ["PD-219", "PD-219E"]);
addPantumModels(["M6509", "M6509NW"], ["PD-219", "PD-219E"], "МФУ");
// TL-410 family, including yield variants and drum.
const tl410Models = [
  "P3010D",
  "P3010DW",
  "P3300DN",
  "P3300DW",
  "M6700D",
  "M6700DW",
  "M6800FDW",
  "M7100DN",
  "M7100DW",
  "M7200FD",
  "M7200FDN",
  "M7200FDW",
  "M7300FDN",
  "M7300FDW",
];
addPantumModels(
  tl410Models,
  ["TL-410", "TL-410H", "TL-410X", "TL-410U", "DL-410"],
  "Принтер/МФУ",
);
// Newer regional official product list adds M7310 models to TL-410 family.
addPantumModels(
  ["M7310DN", "M7310DW"],
  ["TL-410", "TL-410H", "TL-410X", "TL-410U", "DL-410"],
  "МФУ",
);
// TL-425 family.
addPantumModels(
  ["P3305DN", "P3305DW", "M7105DN", "M7105DW"],
  ["TL-425H", "TL-425X", "TL-425U", "DL-425X"],
  "Принтер/МФУ",
);
// TL-5120 family: BM/BP5100 range.
const bm5100 = [
  "BP5100DN",
  "BP5100DW",
  "BM5100ADN",
  "BM5100ADW",
  "BM5100FDN",
  "BM5100FDW",
];
addPantumModels(
  bm5100,
  ["TL-5120", "TL-5120H", "TL-5120X", "DL-5120"],
  "Принтер/МФУ",
);
addPantumModels(
  ["BM5110ADN", "BM5110ADW"],
  ["TL-5120P", "TL-5120HP", "TL-5120XP", "DL-5120"],
  "МФУ",
);
// BM/BP2300 family: exact compatibility is shown in Pantum's EU catalogue.
addPantumModels(
  ["BM2300AW", "BM2300NW", "BM2300W", "BP2300W", "BP2300NW"],
  ["TL-A2310H"],
  "Принтер/МФУ",
);
// Newer 4201 series.
addPantumModels(
  ["BM270ADN", "BM330ADN", "BM420ADN", "CM270ADN", "CM330ADN", "CM420ADN"],
  ["PF-270B"],
  "Принтер/МФУ",
);
const series4201 = [
  "BP4200D",
  "BP4200DN",
  "BP4200DW",
  "BM4200D",
  "BM4200DN",
  "BM4200DW",
  "BM4200AD",
  "BM4200ADN",
  "BM4240ADW",
  "BM4300ADW",
];
addPantumModels(
  series4201,
  ["TL-*4201", "TL-*4201H", "TL-*4201X", "TL-*4201U", "DL-*4201"],
  "Принтер/МФУ",
);
addPantumModels(
  ["BP5200DN", "BP5200DW"],
  ["TL-*5220", "TL-*5220H", "TL-*5220X", "DL-*5220"],
  "Принтер",
);
addPantumModels(
  ["BP5205DN", "BP5205DW"],
  ["TL-*5225", "TL-*5225H", "TL-*5225X", "DL-*5225"],
  "Принтер",
);
// Color laser 1100 series.
const color1100 = [
  "CP1100",
  "CP1100DW",
  "CM1100DN",
  "CM1100DW",
  "CM1100ADN",
  "CM1100ADW",
];
addPantumModels(
  color1100,
  [
    "CTL-1100C",
    "CTL-1100M",
    "CTL-1100Y",
    "CTL-1100K",
    "CTL-1100HC",
    "CTL-1100HM",
    "CTL-1100HY",
    "CTL-1100HK",
    "CTL-1100XC",
    "CTL-1100XM",
    "CTL-1100XY",
    "CTL-1100XK",
  ],
  "Принтер/МФУ",
  "Цветной лазерный",
  "Цветной",
);
// Color laser 2000 series.
const color2000 = ["CP2200DW", "CM2200FDW"];
addPantumModels(
  color2000,
  [
    "CTL-2000C",
    "CTL-2000M",
    "CTL-2000Y",
    "CTL-2000K",
    "CTL-2000HC",
    "CTL-2000HM",
    "CTL-2000HY",
    "CTL-2000HK",
    "CWT-2000",
  ],
  "Принтер/МФУ",
  "Цветной лазерный",
  "Цветной",
);
const color2300 = ["CM230DN", "CM230ADN"];
addPantumModels(
  color2300,
  [
    "CTL-2300C",
    "CTL-2300M",
    "CTL-2300Y",
    "CTL-2300K",
    "CTL-2300HC",
    "CTL-2300HM",
    "CTL-2300HY",
    "CTL-2300HK",
  ],
  "МФУ",
  "Цветной лазерный",
  "Цветной",
);
const color2600 = ["CM270ADN", "CM330ADN", "CM420ADN"];
addPantumModels(
  color2600,
  ["CWT-2600", "CDO-2600 Color", "CDO-2600 Black"],
  "МФУ",
  "Цветной лазерный",
  "Цветной",
);
const color2800 = ["CP2800DN", "CP2800DW", "CM2800ADN PLUS", "CM2800ADW PLUS"];
addPantumModels(
  color2800,
  [
    "CWT-2800",
    "CTL-A2800C",
    "CTL-A2800M",
    "CTL-A2800Y",
    "CTL-A2800K",
    "CTL-A2800HC",
    "CTL-A2800HM",
    "CTL-A2800HY",
    "CTL-A2800HK",
  ],
  "Принтер/МФУ",
  "Цветной лазерный",
  "Цветной",
);
// Recent European 2100 series.
const color2100 = ["CP2100DW", "CM2100ADW"];
addPantumModels(
  color2100,
  [
    "CTL-A2100C",
    "CTL-A2100M",
    "CTL-A2100Y",
    "CTL-A2100K",
    "CTL-A2100HC",
    "CTL-A2100HM",
    "CTL-A2100HY",
    "CTL-A2100HK",
    "CWT-2100",
  ],
  "Принтер/МФУ",
  "Цветной лазерный",
  "Цветной",
);
// Add official 2100-series SKUs to the same consumables table.
pantumConsumables.push(
  { sku: "CTL-A2100C", color: "Голубой", kind: "Тонер" },
  { sku: "CTL-A2100M", color: "Пурпурный", kind: "Тонер" },
  { sku: "CTL-A2100Y", color: "Жёлтый", kind: "Тонер" },
  { sku: "CTL-A2100K", color: "Чёрный", kind: "Тонер" },
  { sku: "CTL-A2100HC", color: "Голубой", kind: "Тонер" },
  { sku: "CTL-A2100HM", color: "Пурпурный", kind: "Тонер" },
  { sku: "CTL-A2100HY", color: "Жёлтый", kind: "Тонер" },
  { sku: "CTL-A2100HK", color: "Чёрный", kind: "Тонер" },
);
if (
  !one(
    "SELECT version FROM schema_migrations WHERE version='pantum-printer-catalog-2026-12-17-v1'",
  )
) {
  db.run("BEGIN");
  try {
    const pantumConsumableIds = new Map<string, number>();
    for (const c of pantumConsumables) {
      let found = one("SELECT id FROM cartridges WHERE article_number=?", [
        c.sku,
      ]);
      if (!found) {
        const name = `Pantum ${c.sku} — ${c.kind.toLowerCase()} (${c.color.toLowerCase()})`;
        db.run(
          "INSERT OR IGNORE INTO cartridges(brand,model,color,name,article_number,manufacturer,notes,cartridge_type,source_url,verified_at,compatibility_source) VALUES (?,?,?,?,?,?,?,?,?,?,?)",
          [
            "Pantum",
            c.sku,
            c.color,
            name,
            c.sku,
            "Pantum",
            "Оригинальный расходный материал Pantum. Варианты ёмкости и тип узла учитываются раздельно.",
            c.kind,
            pantumCatalogSource,
            pantumCatalogVerifiedAt,
            pantumCatalogSource,
          ],
        );
        found = one("SELECT id FROM cartridges WHERE article_number=?", [
          c.sku,
        ]);
      }
      if (found) pantumConsumableIds.set(c.sku, Number(found.id));
    }
    for (const item of pantumModelRows) {
      const aliases = [
        ...new Set([
          item.model,
          `Pantum ${item.model}`,
          item.model.replace(/\s+/g, "-"),
          item.model.replace(/\s+/g, ""),
        ]),
      ].join(" | ");
      const modelNotes = item.consumables.length
        ? "Совместимость указана в официальном каталоге расходных материалов Pantum; варианты картриджей и барабанов перечислены отдельно."
        : "Расходный материал не подтверждён для этой модели.";
      let modelRow = one(
        "SELECT id FROM printer_models WHERE lower(brand)='pantum' AND lower(model)=lower(?)",
        [item.model],
      );
      if (!modelRow) {
        db.run(
          "INSERT OR IGNORE INTO printer_models(brand,model,technology,notes,aliases,device_type,color_mode,print_format,source_url,verified_at) VALUES (?,?,?,?,?,?,?,?,?,?)",
          [
            "Pantum",
            item.model,
            item.technology ?? null,
            modelNotes,
            aliases,
            item.type ?? null,
            item.colorMode ?? null,
            item.format ?? null,
            pantumCatalogSource,
            pantumCatalogVerifiedAt,
          ],
        );
        modelRow = one(
          "SELECT id FROM printer_models WHERE lower(brand)='pantum' AND lower(model)=lower(?)",
          [item.model],
        );
      }
      if (!modelRow) continue;
      const modelId = Number(modelRow.id);
      db.run(
        "UPDATE printer_models SET aliases=CASE WHEN trim(aliases)='' THEN ? ELSE aliases || ' | ' || ? END,source_url=CASE WHEN trim(source_url)='' THEN ? ELSE source_url END,verified_at=CASE WHEN trim(verified_at)='' THEN ? ELSE verified_at END WHERE id=?",
        [
          aliases,
          aliases,
          pantumCatalogSource,
          pantumCatalogVerifiedAt,
          modelId,
        ],
      );
      for (const sku of item.consumables) {
        const consumableId = pantumConsumableIds.get(sku);
        if (consumableId) {
          db.run(
            "INSERT OR IGNORE INTO compatibility(cartridge_id,printer_model_id,kind,notes,compatibility_source,created_at,updated_at) VALUES (?,?,'EXACT',?,?,?,?)",
            [
              consumableId,
              modelId,
              `Совместимость модели ${item.model} с расходником ${sku} указана в официальном каталоге Pantum.`,
              pantumCatalogSource,
              pantumCatalogVerifiedAt,
              pantumCatalogVerifiedAt,
            ],
          );
        }
      }
    }
    db.run(
      "INSERT INTO schema_migrations(version) VALUES ('pantum-printer-catalog-2026-12-17-v1')",
    );
    db.run("COMMIT");
    persist();
  } catch (e) {
    try {
      db.run("ROLLBACK");
    } catch {}
    throw e;
  }
}

if (
  !one(
    "SELECT version FROM schema_migrations WHERE version='kyocera-printer-catalog-2026-12-17-v1'",
  )
) {
  db.run("BEGIN");
  try {
    const kyoceraCartridgeIds = new Map<string, number>();
    const allToners = [...kyoceraToners];
    for (const [model, article] of kyoceraLegacyParts) {
      if (!allToners.some((t) => t[1] === article))
        allToners.push([`Part ${article}`, article, "Чёрный"]);
    }
    for (const [model, article, color] of allToners) {
      let found = one("SELECT id FROM cartridges WHERE article_number=?", [
        article,
      ]);
      if (!found) {
        const name = `Kyocera ${model} (${article}), ${color.toLowerCase()}`;
        db.run(
          "INSERT OR IGNORE INTO cartridges(brand,model,color,name,article_number,manufacturer,notes,cartridge_type,source_url,verified_at,compatibility_source) VALUES (?,?,?,?,?,?,?,?,?,?,?)",
          [
            "Kyocera",
            model,
            color,
            name,
            article,
            "Kyocera",
            "Оригинальный тонер-комплект Kyocera для европейского региона.",
            "Тонер",
            kyoceraCatalogSource,
            kyoceraCatalogVerifiedAt,
            kyoceraCatalogSource,
          ],
        );
        found = one("SELECT id FROM cartridges WHERE article_number=?", [
          article,
        ]);
      }
      if (found) kyoceraCartridgeIds.set(model, Number(found.id));
    }
    for (const item of kyoceraModelRows) {
      const aliases = [
        ...new Set([
          item.model.replace(/^ECOSYS\s*/i, ""),
          item.model.replace(/\s+/g, "-"),
          item.model.replace(/\s+/g, ""),
        ]),
      ].join(" | ");
      const modelNotes = item.toners.length
        ? "Расходные материалы указаны в официальной европейской таблице совместимости Kyocera."
        : "Картридж: Установлен. Точный артикул расходного материала не подтверждён; совместимость с другими моделями не заявляется.";
      let modelRow = one(
        "SELECT id FROM printer_models WHERE lower(brand)='kyocera' AND lower(model)=lower(?)",
        [item.model],
      );
      if (!modelRow) {
        db.run(
          "INSERT OR IGNORE INTO printer_models(brand,model,technology,notes,aliases,device_type,color_mode,print_format,source_url,verified_at) VALUES (?,?,?,?,?,?,?,?,?,?)",
          [
            "Kyocera",
            item.model,
            item.technology || "Лазерный",
            modelNotes,
            aliases,
            item.type || "Принтер",
            item.technology === "Цветной лазерный" ? "Цветной" : "Чёрно-белый",
            "A4",
            kyoceraCatalogSource,
            kyoceraCatalogVerifiedAt,
          ],
        );
        modelRow = one(
          "SELECT id FROM printer_models WHERE lower(brand)='kyocera' AND lower(model)=lower(?)",
          [item.model],
        );
      }
      if (!modelRow) continue;
      const modelId = Number(modelRow.id);
      db.run(
        "UPDATE printer_models SET aliases=CASE WHEN trim(aliases)='' THEN ? ELSE aliases || ' | ' || ? END,source_url=CASE WHEN trim(source_url)='' THEN ? ELSE source_url END,verified_at=CASE WHEN trim(verified_at)='' THEN ? ELSE verified_at END WHERE id=?",
        [
          aliases,
          aliases,
          kyoceraCatalogSource,
          kyoceraCatalogVerifiedAt,
          modelId,
        ],
      );
      for (const toner of item.toners) {
        const cartridgeId = kyoceraCartridgeIds.get(toner);
        if (cartridgeId) {
          db.run(
            "INSERT OR IGNORE INTO compatibility(cartridge_id,printer_model_id,kind,notes,compatibility_source,created_at,updated_at) VALUES (?,?,'EXACT',?,?,?,?)",
            [
              cartridgeId,
              modelId,
              "Точная модель и артикул расходника указаны в официальной европейской таблице совместимости Kyocera.",
              kyoceraCatalogSource,
              kyoceraCatalogVerifiedAt,
              kyoceraCatalogVerifiedAt,
            ],
          );
        }
      }
    }
    for (const [model, article] of kyoceraLegacyParts) {
      const aliases = model;
      let modelRow = one(
        "SELECT id FROM printer_models WHERE lower(brand)='kyocera' AND lower(model)=lower(?)",
        [model],
      );
      if (!modelRow) {
        db.run(
          "INSERT OR IGNORE INTO printer_models(brand,model,technology,notes,aliases,device_type,color_mode,print_format,source_url,verified_at) VALUES (?,?,?,?,?,?,?,?,?,?)",
          [
            "Kyocera",
            model,
            "Лазерный",
            "Расходник указан в официальной таблице Kyocera по артикулу; отдельное коммерческое обозначение тонера не приведено.",
            aliases,
            "МФУ",
            "Чёрно-белый",
            "A4",
            kyoceraCatalogSource,
            kyoceraCatalogVerifiedAt,
          ],
        );
        modelRow = one(
          "SELECT id FROM printer_models WHERE lower(brand)='kyocera' AND lower(model)=lower(?)",
          [model],
        );
      }
      const cartridgeId = kyoceraCartridgeIds.get(`Part ${article}`);
      if (modelRow && cartridgeId) {
        db.run(
          "INSERT OR IGNORE INTO compatibility(cartridge_id,printer_model_id,kind,notes,compatibility_source,created_at,updated_at) VALUES (?,?,'EXACT',?,?,?,?)",
          [
            cartridgeId,
            Number(modelRow.id),
            "Совместимость по артикулу оригинального расходного материала из таблицы Kyocera.",
            kyoceraCatalogSource,
            kyoceraCatalogVerifiedAt,
            kyoceraCatalogVerifiedAt,
          ],
        );
      }
    }
    db.run(
      "INSERT INTO schema_migrations(version) VALUES ('kyocera-printer-catalog-2026-12-17-v1')",
    );
    db.run("COMMIT");
    persist();
  } catch (e) {
    try {
      db.run("ROLLBACK");
    } catch {}
    throw e;
  }
}

// Brother: verified European model/consumable compatibility catalogue.
const brotherCatalogSource =
  "https://www.brother.eu/-/media/pdf/de/line-up/brother_verbrauchsmaterial_fuer_tintenstrahl_und_laserdrucker.pdf";
const brotherVerifiedAt = "2026-12-17";
const brotherConsumables = [
  "TN-1050",
  "TN-2000",
  "TN-2005",
  "TN-2010",
  "TN-2110",
  "TN-2120",
  "TN-2210",
  "TN-2220",
  "TN-2310",
  "TN-2320",
  "TN-2410",
  "TN-2420",
  "TN-2510",
  "TN-2510XL",
  "TN-3030",
  "TN-3060",
  "TN-3130",
  "TN-3170",
  "TN-3230",
  "TN-3280",
  "TN-3330",
  "TN-3380",
  "TN-3390",
  "TN-3430",
  "TN-3480",
  "TN-3512",
  "TN-3520",
  "TN-3600",
  "TN-3600XL",
  "TN-3600XXL",
  "TN-3610",
  "TN-3610XL",
  "DR-2200",
  "DR-2300",
  "DR-2400",
  "DR-2510",
  "DR-3100",
  "DR-3200",
  "DR-3300",
  "DR-3400",
  "DR-3600",
];
const brotherModelRows: Array<{
  model: string;
  consumables: string[];
  type: string;
}> = [];
const addBrotherModels = (
  models: string[],
  consumables: string[],
  type = "Принтер",
) => {
  for (const model of models)
    brotherModelRows.push({ model, consumables, type });
};
addBrotherModels(
  ["HL-1110", "HL-1112", "HL-1210W", "HL-1212W"],
  ["TN-1050"],
  "Принтер",
);
addBrotherModels(
  ["DCP-1510", "DCP-1512", "DCP-1610W", "DCP-1612W"],
  ["TN-1050"],
  "МФУ",
);
addBrotherModels(["MFC-1810", "MFC-1910W"], ["TN-1050"], "МФУ");
addBrotherModels(["HL-2030", "HL-2040", "HL-2070N"], ["TN-2000"], "Принтер");
addBrotherModels(["HL-2035", "HL-2037"], ["TN-2005"], "Принтер");
addBrotherModels(["DCP-7010", "DCP-7025"], ["TN-2000"], "МФУ");
addBrotherModels(["MFC-7420", "MFC-7820N"], ["TN-2000"], "МФУ");
addBrotherModels(["HL-2130", "HL-2132", "HL-2135W"], ["TN-2010"], "Принтер");
addBrotherModels(["DCP-7055", "DCP-7055W", "DCP-7057"], ["TN-2010"], "МФУ");
addBrotherModels(["HL-2140", "HL-2150N", "HL-2170W"], ["TN-2110"], "Принтер");
addBrotherModels(["DCP-7030", "DCP-7040", "DCP-7045N"], ["TN-2110"], "МФУ");
addBrotherModels(
  ["MFC-7320", "MFC-7440N", "MFC-7840W", "MFC-7360N", "MFC-7460DN"],
  ["TN-2120"],
  "МФУ",
);
addBrotherModels(
  ["HL-2240", "HL-2240D", "HL-2250DN", "HL-2270DW"],
  ["TN-2210", "TN-2220"],
  "Принтер",
);
addBrotherModels(
  ["DCP-7060D", "DCP-7065DN", "DCP-7070DW"],
  ["TN-2210", "TN-2220"],
  "МФУ",
);
addBrotherModels(
  ["MFC-7360N", "MFC-7460DN", "MFC-7860DW"],
  ["TN-2210", "TN-2220", "DR-2200"],
  "МФУ",
);
addBrotherModels(
  ["HL-L2300D", "HL-L2340DW", "HL-L2360DN", "HL-L2365DW"],
  ["TN-2310", "TN-2320", "DR-2300"],
  "Принтер",
);
addBrotherModels(
  ["DCP-L2500D", "DCP-L2520DW", "DCP-L2540DN", "DCP-L2560DW"],
  ["TN-2310", "TN-2320", "DR-2300"],
  "МФУ",
);
addBrotherModels(
  ["MFC-L2700DN", "MFC-L2700DW", "MFC-L2720DW", "MFC-L2740DW"],
  ["TN-2310", "TN-2320", "DR-2300"],
  "МФУ",
);
addBrotherModels(
  ["HL-L2310D", "HL-L2350DW", "HL-L2357DW", "HL-L2370DN", "HL-L2375DW"],
  ["TN-2410", "TN-2420", "DR-2400"],
  "Принтер",
);
addBrotherModels(
  ["DCP-L2510D", "DCP-L2530DW", "DCP-L2550DN"],
  ["TN-2410", "TN-2420", "DR-2400"],
  "МФУ",
);
addBrotherModels(
  ["MFC-L2710DN", "MFC-L2710DW", "MFC-L2730DW", "MFC-L2750DW"],
  ["TN-2410", "TN-2420", "DR-2400"],
  "МФУ",
);
addBrotherModels(
  ["HL-L2400DW", "HL-L2400DWE", "HL-L2445DW", "HL-L2447DW"],
  ["TN-2510", "DR-2510"],
  "Принтер",
);
addBrotherModels(
  [
    "DCP-L2620DW",
    "DCP-L2627DW",
    "DCP-L2627DWE",
    "DCP-L2627DWXL",
    "DCP-L2660DW",
    "DCP-L2665DW",
  ],
  ["TN-2510", "DR-2510"],
  "МФУ",
);
addBrotherModels(
  [
    "MFC-L2800DW",
    "MFC-L2827DW",
    "MFC-L2827DWXL",
    "MFC-L2835DW",
    "MFC-L2860DW",
    "MFC-L2860DWE",
  ],
  ["TN-2510XL", "DR-2510"],
  "МФУ",
);
addBrotherModels(
  [
    "HL-5130",
    "HL-5140",
    "HL-5140LT",
    "HL-5150D",
    "HL-5150DLT",
    "HL-5170DN",
    "HL-5170DNLT",
  ],
  ["TN-3030"],
  "Принтер",
);
addBrotherModels(
  ["DCP-8040", "DCP-8040LT", "DCP-8045D", "DCP-8045DN"],
  ["TN-3030"],
  "МФУ",
);
addBrotherModels(
  ["MFC-8440", "MFC-8440LT", "MFC-8840D", "MFC-8840DN", "MFC-8220"],
  ["TN-3060"],
  "МФУ",
);
addBrotherModels(
  ["HL-5240", "HL-5250DN", "HL-5270DN", "HL-5280DW", "HL-5340L"],
  ["TN-3130", "TN-3170"],
  "Принтер",
);
addBrotherModels(["DCP-8060", "DCP-8065DN"], ["TN-3130", "TN-3170"], "МФУ");
addBrotherModels(
  ["MFC-8460N", "MFC-8860DN", "MFC-8870DW"],
  ["TN-3130", "TN-3170", "DR-3100"],
  "МФУ",
);
addBrotherModels(
  [
    "HL-5340D",
    "HL-5350DN",
    "HL-5350DNLT",
    "HL-5370DW",
    "HL-5370DWT",
    "HL-5380DN",
  ],
  ["TN-3230", "TN-3280"],
  "Принтер",
);
addBrotherModels(["DCP-8070D", "DCP-8085DN"], ["TN-3230", "TN-3280"], "МФУ");
addBrotherModels(
  ["MFC-8370DN", "MFC-8380DN", "MFC-8880DN", "MFC-8890DW"],
  ["TN-3230", "TN-3280", "DR-3200"],
  "МФУ",
);
addBrotherModels(
  [
    "HL-5440D",
    "HL-5450DN",
    "HL-5450DNT",
    "HL-5470DW",
    "HL-6180DW",
    "HL-6180DWT",
  ],
  ["TN-3330", "TN-3380", "TN-3390"],
  "Принтер",
);
addBrotherModels(
  ["DCP-8110DN", "DCP-8250DN"],
  ["TN-3330", "TN-3380", "TN-3390"],
  "МФУ",
);
addBrotherModels(
  ["MFC-8510DN", "MFC-8520DN", "MFC-8950DW", "MFC-8950DWT"],
  ["TN-3330", "TN-3380", "TN-3390", "DR-3300"],
  "МФУ",
);
addBrotherModels(
  [
    "HL-L5000D",
    "HL-L5100DN",
    "HL-L5100DNT",
    "HL-L5100DNTT",
    "HL-L5100DNTT abschließbar",
    "HL-L5200DW",
  ],
  ["TN-3430", "TN-3480", "DR-3400"],
  "Принтер",
);
addBrotherModels(
  ["HL-L6300DW"],
  ["TN-3430", "TN-3480", "TN-3512", "DR-3400"],
  "Принтер",
);
addBrotherModels(
  ["HL-L6400DW", "HL-L6400DWT", "HL-L6400DWTT", "HL-L6400DWTT abschließbar"],
  ["TN-3430", "TN-3480", "TN-3512", "TN-3520", "DR-3400"],
  "Принтер",
);
addBrotherModels(["DCP-L5500DN"], ["TN-3430", "TN-3480", "DR-3400"], "МФУ");
addBrotherModels(
  ["DCP-L6600DW"],
  ["TN-3430", "TN-3480", "TN-3512", "DR-3400"],
  "МФУ",
);
addBrotherModels(
  ["MFC-L5700DN", "MFC-L5750DW"],
  ["TN-3430", "TN-3480", "DR-3400"],
  "МФУ",
);
addBrotherModels(
  ["MFC-L6800DW", "MFC-L6800DWT"],
  ["TN-3430", "TN-3480", "TN-3512", "DR-3400"],
  "МФУ",
);
addBrotherModels(
  ["MFC-L6900DW"],
  ["TN-3430", "TN-3480", "TN-3512", "TN-3520", "DR-3400"],
  "МФУ",
);
addBrotherModels(
  [
    "HL-L5210DN",
    "HL-L5210DNT",
    "HL-L5210DNTT",
    "HL-L5210DW",
    "HL-L5210DWT",
    "HL-L6210DW",
    "HL-L6410DN",
  ],
  ["TN-3600", "TN-3600XL", "TN-3600XXL", "TN-3610", "TN-3610XL", "DR-3600"],
  "Принтер",
);
addBrotherModels(
  ["DCP-L5510DW"],
  ["TN-3600", "TN-3600XL", "TN-3600XXL", "DR-3600"],
  "МФУ",
);
addBrotherModels(
  ["MFC-L5710DN", "MFC-L5710DW"],
  ["TN-3600", "TN-3600XL", "TN-3600XXL", "DR-3600"],
  "МФУ",
);
addBrotherModels(
  ["MFC-L6710DN"],
  ["TN-3600", "TN-3600XL", "TN-3600XXL", "TN-3610", "TN-3610XL", "DR-3600"],
  "МФУ",
);
addBrotherModels(
  ["MFC-L6710DW"],
  ["TN-3600", "TN-3600XL", "TN-3600XXL", "TN-3610", "DR-3600"],
  "МФУ",
);
addBrotherModels(
  ["MFC-L6910DN"],
  ["TN-3600", "TN-3600XL", "TN-3600XXL", "TN-3610", "TN-3610XL", "DR-3600"],
  "МФУ",
);
if (
  !one(
    "SELECT version FROM schema_migrations WHERE version='brother-printer-catalog-2026-12-17-v1'",
  )
) {
  db.run("BEGIN");
  try {
    const brotherConsumableIds = new Map<string, number>();
    for (const sku of brotherConsumables) {
      let found = one("SELECT id FROM cartridges WHERE article_number=?", [
        sku,
      ]);
      if (!found) {
        const isDrum = sku.startsWith("DR-");
        db.run(
          "INSERT OR IGNORE INTO cartridges(brand,model,color,name,article_number,manufacturer,notes,cartridge_type,source_url,verified_at,compatibility_source) VALUES (?,?,?,?,?,?,?,?,?,?,?)",
          [
            "Brother",
            sku,
            "Чёрный",
            `Brother ${sku} (${isDrum ? "фотобарабан" : "тонер"})`,
            sku,
            "Brother",
            "Оригинальный расходный материал Brother; совместимость внесена по официальному европейскому каталогу.",
            isDrum ? "Фотобарабан" : "Тонер",
            brotherCatalogSource,
            brotherVerifiedAt,
            brotherCatalogSource,
          ],
        );
        found = one("SELECT id FROM cartridges WHERE article_number=?", [sku]);
      }
      if (found) brotherConsumableIds.set(sku, Number(found.id));
    }
    for (const item of brotherModelRows) {
      const aliases = [
        ...new Set([
          item.model,
          `Brother ${item.model}`,
          item.model.replace(/-/g, " "),
          item.model.replace(/-/g, ""),
        ]),
      ].join(" | ");
      let modelRow = one(
        "SELECT id FROM printer_models WHERE lower(brand)='brother' AND lower(model)=lower(?)",
        [item.model],
      );
      if (!modelRow) {
        db.run(
          "INSERT INTO printer_models(brand,model,technology,notes,aliases,device_type,color_mode,print_format,source_url,verified_at) VALUES (?,?,?,?,?,?,?,?,?,?)",
          [
            "Brother",
            item.model,
            "Лазерный",
            "Совместимые тонер-картриджи и фотобарабаны указаны в официальном европейском каталоге Brother.",
            aliases,
            item.type,
            "Чёрно-белый",
            "A4",
            brotherCatalogSource,
            brotherVerifiedAt,
          ],
        );
        modelRow = one(
          "SELECT id FROM printer_models WHERE lower(brand)='brother' AND lower(model)=lower(?)",
          [item.model],
        );
      }
      if (!modelRow) continue;
      const modelId = Number(modelRow.id);
      db.run(
        "UPDATE printer_models SET aliases=CASE WHEN trim(aliases)='' THEN ? ELSE aliases || ' | ' || ? END,source_url=CASE WHEN trim(source_url)='' THEN ? ELSE source_url END,verified_at=CASE WHEN trim(verified_at)='' THEN ? ELSE verified_at END WHERE id=?",
        [aliases, aliases, brotherCatalogSource, brotherVerifiedAt, modelId],
      );
      for (const sku of item.consumables) {
        const consumableId = brotherConsumableIds.get(sku);
        if (consumableId)
          db.run(
            "INSERT OR IGNORE INTO compatibility(cartridge_id,printer_model_id,kind,notes,compatibility_source,created_at,updated_at) VALUES (?,?,'EXACT',?,?,?,?)",
            [
              consumableId,
              modelId,
              `Совместимость Brother ${item.model} с расходником ${sku} указана в официальном каталоге Brother.`,
              brotherCatalogSource,
              brotherVerifiedAt,
              brotherVerifiedAt,
            ],
          );
      }
    }
    db.run(
      "INSERT INTO schema_migrations(version) VALUES ('brother-printer-catalog-2026-12-17-v1')",
    );
    db.run("COMMIT");
    persist();
  } catch (e) {
    try {
      db.run("ROLLBACK");
    } catch {}
    throw e;
  }
}

// Manufacturer model catalog extension. Adds only device model names, not toner compatibility.
// This migration is additive so existing room, printer, cartridge and history IDs remain unchanged.
const extendedModelCatalogVersion =
  "epson-lexmark-samsung-model-catalog-2026-12-18-v1";
const extendedModelCatalogVerifiedAt = "2026-12-18";
const epsonModelCatalogSource = "https://www.epson.eu/en_EU/faq/KA-02075";
const epsonLegacyCatalogSource = "https://www.epson.eu/en_EU/faq/KA-01341";
const epsonBusinessCatalogSource = "https://www.epson.eu/en_EU/faq/KA-01982";
const lexmarkModelCatalogSource =
  "https://support.lexmark.com/en_us/printers.html";
const samsungModelCatalogSource =
  "https://www.obv-shop.de/Druckermodelle/Samsung";
const epsonCatalogGroups: Record<string, string[]> = {
  ecotank: [
    "ET-15000",
    "ET-14000",
    "ET-16500",
    "ET-2500",
    "ET-2550",
    "ET-2600",
    "ET-2605",
    "ET-2610",
    "ET-2611",
    "ET-2612",
    "ET-2614",
    "ET-2615",
    "ET-2650",
    "ET-2700",
    "ET-2710",
    "ET-2711",
    "ET-2712",
    "ET-2714",
    "ET-2715",
    "ET-2720",
    "ET-2721",
    "ET-2726",
    "ET-2750",
    "ET-2750U",
    "ET-2751",
    "ET-2756",
    "ET-2810",
    "ET-2811",
    "ET-2812",
    "ET-2814",
    "ET-2815",
    "ET-2820",
    "ET-2821",
    "ET-2825",
    "ET-2826",
    "ET-2830",
    "ET-2840",
    "ET-2850",
    "ET-2850U",
    "ET-2851",
    "ET-2856",
    "ET-2860",
    "ET-2861",
    "ET-2862",
    "ET-2864",
    "ET-2865",
    "ET-2870",
    "ET-2870U",
    "ET-2871",
    "ET-2875",
    "ET-2876",
    "ET-3700",
    "ET-3750",
    "ET-3850",
    "ET-4500",
    "ET-4550",
    "ET-4700",
    "ET-4750",
    "ET-4750U",
    "ET-4800",
    "ET-4810",
    "ET-4850",
    "ET-4850U",
    "ET-4856",
    "ET-5150",
    "ET-5170",
    "ET-5185",
    "ET-5700",
    "ET-5800",
    "ET-7700",
    "ET-7750",
    "ET-8500",
    "ET-8550",
    "ET-8700",
  ],
  ecotank_mono: [
    "ET-M1100",
    "ET-M1120",
    "ET-M1140",
    "ET-M1170",
    "ET-M1170U",
    "ET-M1180",
    "ET-M1180B",
    "ET-M2120",
    "ET-M2140",
    "ET-M2170",
    "ET-M3140",
    "ET-M3170",
    "ET-M3180",
    "ET-M3180B",
  ],
  l_series: [
    "L100",
    "L110",
    "L120",
    "L1250",
    "L1270",
    "L130",
    "L132",
    "L200",
    "L210",
    "L220",
    "L222",
    "L300",
    "L3050",
    "L3060",
    "L3070",
    "L310",
    "L3110",
    "L312",
    "L3150",
    "L3151",
    "L3156",
    "L3160",
    "L3250",
    "L3251",
    "L3252",
    "L3256",
    "L3260",
    "L3266",
    "L3270",
    "L3271",
    "L3276",
    "L3280",
    "L3286",
    "L350",
    "L355",
    "L3560",
    "L360",
    "L362",
    "L364",
    "L365",
    "L366",
    "L375",
    "L380",
    "L382",
    "L385",
    "L386",
    "L395",
    "L396",
    "L405",
    "L4150",
    "L4156",
    "L4160",
    "L4167",
    "L4260",
    "L4266",
    "L4267",
    "L455",
    "L456",
    "L475",
    "L485",
    "L486",
    "L495",
    "L5190",
    "L5290",
    "L5296",
    "L5310",
    "L5316",
    "L550",
    "L555",
    "L5590",
    "L565",
    "L566",
    "L575",
    "L605",
    "L6160",
    "L6170",
    "L6176",
    "L6190",
    "L6260",
    "L6270",
    "L6276",
    "L6290",
    "L6460",
    "L6490",
    "L6499",
    "L655",
    "L800",
    "L805",
    "L8050",
    "L810",
    "L8160",
    "L8180",
    "L850",
    "L8500",
    "L11050",
    "L14150",
    "L1455",
    "L1800",
    "L18050",
    "L1300",
  ],
  m_series: [
    "M1050",
    "M1120",
    "M1170",
    "M1180",
    "M200",
    "M2050",
    "M2110",
    "M2120",
    "M2170",
    "M3170",
    "M3180",
  ],
  workforce: [
    "WF-100",
    "WF-110",
    "WF-2010",
    "WF-2010W",
    "WF-2110",
    "WF-2510",
    "WF-2520",
    "WF-2528",
    "WF-2530",
    "WF-2538",
    "WF-2540",
    "WF-2548",
    "WF-2630",
    "WF-2650",
    "WF-2660",
    "WF-2750",
    "WF-2751",
    "WF-2760",
    "WF-2810",
    "WF-2820",
    "WF-2830",
    "WF-2835",
    "WF-2840",
    "WF-2845",
    "WF-2850",
    "WF-2860",
    "WF-2865",
    "WF-2870",
    "WF-2880",
    "WF-2885",
    "WF-2910",
    "WF-2930",
    "WF-2935",
    "WF-2950",
    "WF-2960",
    "WF-2965",
    "WF-3010",
    "WF-3520",
    "WF-3530",
    "WF-3540",
    "WF-3620",
    "WF-3640",
    "WF-3820",
    "WF-3823",
    "WF-3825",
    "WF-615",
    "WF-630",
    "WF-635",
    "WF-645",
    "WF-7010",
    "WF-7015",
    "WF-7110",
    "WF-7110DTW",
    "WF-7210",
    "WF-7515",
    "WF-7525",
    "WF-7610",
    "WF-7620",
    "WF-7710",
    "WF-7711",
    "WF-7715",
    "WF-7720",
    "WF-7835",
    "WF-840",
    "WF-845",
  ],
  workforce_pro: [
    "WF-3720",
    "WF-3725",
    "WF-3730",
    "WF-3733",
    "WF-3820",
    "WF-3823",
    "WF-3825",
    "WF-4630",
    "WF-4640",
    "WF-4720",
    "WF-4725",
    "WF-4730",
    "WF-4734",
    "WF-4740",
    "WF-4820",
    "WF-4830",
    "WF-4833",
    "WF-4834",
    "WF-5110",
    "WF-5190",
    "WF-5620",
    "WF-5690",
    "WF-6090",
    "WF-6530",
    "WF-6590",
    "WF-7310",
    "WF-7820",
    "WF-7840",
    "WF-8010",
    "WF-8090",
    "WF-8510",
    "WF-8590",
    "WF-C4810",
    "WF-C5210",
    "WF-C5290",
    "WF-C529R",
    "WF-C5710",
    "WF-C5790",
    "WF-C579R",
    "WF-C8190",
    "WF-C8610",
    "WF-C8690",
    "WF-C869R",
    "WF-C878R",
    "WF-C879R",
    "WF-M1560",
    "WF-M5190",
    "WF-M5194",
    "WF-M5298",
    "WF-M5299",
    "WF-M5690",
    "WF-M5694",
    "WF-M5799",
    "WF-R4640",
    "WF-R5190",
    "WF-R5690",
    "WF-R8590",
    "WP-4010",
    "WP-4015",
    "WP-4020",
    "WP-4025",
    "WP-4090",
    "WP-4095",
    "WP-4515",
    "WP-4520",
    "WP-4525",
    "WP-4530",
    "WP-4532",
    "WP-4533",
    "WP-4535",
    "WP-4540",
    "WP-4545",
    "WP-4590",
    "WP-4595",
  ],
  expression: [
    "XP-55",
    "XP-65",
    "XP-15000",
    "XP-205",
    "XP-212",
    "XP-215",
    "XP-220",
    "XP-225",
    "XP-235",
    "XP-302",
    "XP-303",
    "XP-305",
    "XP-306",
    "XP-3100",
    "XP-3105",
    "XP-313",
    "XP-315",
    "XP-3150",
    "XP-3155",
    "XP-3200",
    "XP-3205",
    "XP-322",
    "XP-323",
    "XP-325",
    "XP-332",
    "XP-335",
    "XP-342",
    "XP-345",
    "XP-352",
    "XP-355",
    "XP-402",
    "XP-405",
    "XP-406",
    "XP-4100",
    "XP-4105",
    "XP-412",
    "XP-413",
    "XP-415",
    "XP-4150",
    "XP-4155",
    "XP-4200",
    "XP-4205",
    "XP-422",
    "XP-423",
    "XP-425",
    "XP-432",
    "XP-435",
    "XP-442",
    "XP-445",
    "XP-452",
    "XP-455",
    "XP-510",
    "XP-5100",
    "XP-5105",
    "XP-5150",
    "XP-5155",
    "XP-520",
    "XP-5200",
    "XP-5205",
    "XP-530",
    "XP-540",
    "XP-600",
    "XP-6000",
    "XP-6005",
    "XP-605",
    "XP-610",
    "XP-6100",
    "XP-6105",
    "XP-615",
    "XP-620",
    "XP-625",
    "XP-630",
    "XP-635",
    "XP-640",
    "XP-645",
    "XP-700",
    "XP-710",
    "XP-7100",
    "XP-720",
    "XP-750",
    "XP-760",
    "XP-800",
    "XP-810",
    "XP-820",
    "XP-830",
    "XP-850",
    "XP-8500",
    "XP-8505",
    "XP-860",
    "XP-8600",
    "XP-8605",
    "XP-8606",
    "XP-8700",
    "XP-900",
    "XP-950",
    "XP-960",
    "XP-970",
  ],
  laser: [
    "AL-CX11",
    "AL-CX11F",
    "AL-CX11N",
    "AL-CX11NF",
    "AL-CX21",
    "AL-MX300DN",
    "AL-MX300DNF",
    "MX20DN",
    "MX20DNF",
  ],
  matrix: [
    "LX-10000F",
    "LX-7000F",
    "FX-2190II",
    "FX-2190IIN",
    "FX-890II",
    "FX-890IIN",
    "LQ-2090II",
    "LQ-2090IIN",
    "LQ-590II",
    "LQ-590IIN",
  ],
  surecolor: [
    "SC-P400",
    "SC-P600",
    "SC-P700",
    "SC-P703",
    "SC-P704",
    "SC-P706",
    "SC-P708",
    "SC-P800",
    "SC-P900",
    "SC-P900E",
    "SC-P903",
    "SC-P904",
    "SC-P906",
    "SC-P908",
  ],
  stylus_pro: [
    "Stylus-Pro-11880",
    "Stylus-Pro-4880",
    "Stylus-Pro-4900",
    "Stylus-Pro-7700",
    "Stylus-Pro-7800",
    "Stylus-Pro-7880",
    "Stylus-Pro-7890",
    "Stylus-Pro-7900",
    "Stylus-Pro-9700",
    "Stylus-Pro-9800",
    "Stylus-Pro-9880",
    "Stylus-Pro-9890",
    "Stylus-Pro-9900",
    "Stylus-Pro-GS6000",
    "Stylus-Pro-WT7900",
  ],
  wide_format: [
    "SureColor-F100",
    "SureColor-F10000",
    "SureColor-F10000H",
    "SureColor-F2000",
    "SureColor-F2100",
    "SureColor-F3000",
    "SureColor-F500",
    "SureColor-F6000",
    "SureColor-F6200",
    "SureColor-F6300",
    "SureColor-F7000",
    "SureColor-F7100",
    "SureColor-F7200",
    "SureColor-F9200",
    "SureColor-F9300",
    "WF-C17590",
    "WF-C20590",
    "WF-C20600",
    "WF-C20750",
    "WF-C21000",
    "WF-M20590",
    "WF-M20590F",
    "WF-M21000",
  ],
};
const lexmarkCatalogGroups: Record<string, string[]> = {
  b: ["B2236", "B2338", "B2442", "B2546", "B2650", "B2865", "B3340", "B3442"],
  c: [
    "C2132",
    "C2240",
    "C2325",
    "C2326",
    "C2335",
    "C2425",
    "C2535",
    "C3224",
    "C3326",
    "C3426",
    "C4150",
    "C4342",
    "C4352",
    "C6160",
    "C9235",
  ],
  cs: [
    "CS310",
    "CS317",
    "CS331",
    "CS410",
    "CS417",
    "CS421",
    "CS431",
    "CS510",
    "CS517",
    "CS521",
    "CS531",
    "CS622",
    "CS632",
    "CS720",
    "CS725",
    "CS727",
    "CS728",
    "CS730",
    "CS735",
    "CS737",
    "CS820",
    "CS827",
    "CS921",
    "CS923",
    "CS927",
    "CS943",
    "CS963",
  ],
  cx: [
    "CX310",
    "CX317",
    "CX331",
    "CX410",
    "CX417",
    "CX421",
    "CX431",
    "CX510",
    "CX517",
    "CX522",
    "CX532",
    "CX622",
    "CX625",
    "CX635",
    "CX725",
    "CX727",
    "CX730",
    "CX735",
    "CX737",
    "CX820",
    "CX825",
    "CX827",
    "CX833",
    "CX860",
    "CX920",
    "CX921",
    "CX922",
    "CX923",
    "CX924",
    "CX930",
    "CX931",
    "CX942",
    "CX943",
    "CX944",
    "CX950",
    "CX951",
    "CX952",
    "CX953",
    "CX961",
    "CX962",
    "CX963",
  ],
  m: [
    "M1140",
    "M1145",
    "M1242",
    "M1246",
    "M1342",
    "M3150",
    "M3250",
    "M3346",
    "M3350",
    "M5155",
    "M5163",
    "M5170",
    "M5255",
    "M5270",
  ],
  mb: ["MB2236", "MB2338", "MB2442", "MB2546", "MB2650", "MB2770", "MB3442"],
  mc: ["MC2325", "MC2425", "MC2535", "MC2640", "MC3224", "MC3326", "MC3426"],
  ms: [
    "MS310",
    "MS312",
    "MS315",
    "MS317",
    "MS321",
    "MS331",
    "MS410",
    "MS415",
    "MS417",
    "MS421",
    "MS431",
    "MS510",
    "MS517",
    "MS521",
    "MS531",
    "MS610",
    "MS610DE",
    "MS617",
    "MS621",
    "MS622",
    "MS631",
    "MS632",
    "MS710",
    "MS711",
    "MS725",
    "MS810",
    "MS810DE",
    "MS811",
    "MS812",
    "MS812DE",
    "MS817",
    "MS818",
    "MS821",
    "MS822",
    "MS823",
    "MS825",
    "MS826",
    "MS911",
  ],
  mx: [
    "MX310",
    "MX317",
    "MX321",
    "MX331",
    "MX410",
    "MX417",
    "MX421",
    "MX431",
    "MX432",
    "MX510",
    "MX511",
    "MX517",
    "MX521",
    "MX522",
    "MX532",
    "MX610",
    "MX611",
    "MX617",
    "MX622",
    "MX632",
    "MX710",
    "MX711",
    "MX717",
    "MX718",
    "MX721",
    "MX722",
    "MX725",
    "MX810",
    "MX811",
    "MX812",
    "MX822",
    "MX826",
    "MX910",
    "MX911",
    "MX912",
    "MX931",
    "MX951",
    "MX953",
  ],
  xc: [
    "XC2130",
    "XC2132",
    "XC2235",
    "XC2326",
    "XC2335",
    "XC2342",
    "XC4140",
    "XC4143",
    "XC4150",
    "XC4153",
    "XC4240",
    "XC4342",
    "XC4352",
    "XC6152",
    "XC6153",
    "XC8155",
    "XC8160",
    "XC8163",
    "XC8355",
    "XC9225",
    "XC9235",
    "XC9245",
    "XC9255",
    "XC9265",
    "XC9325",
    "XC9335",
    "XC9445",
    "XC9455",
    "XC9465",
    "XC9525",
    "XC9535",
    "XC9635",
    "XC9645",
    "XC9655",
  ],
  xm: [
    "XM1135",
    "XM1140",
    "XM1145",
    "XM1242",
    "XM1246",
    "XM1342",
    "XM3142",
    "XM3146",
    "XM3150",
    "XM3250",
    "XM3346",
    "XM3350",
    "XM5163",
    "XM5170",
    "XM5263",
    "XM5270",
    "XM5365",
    "XM5370",
    "XM7155",
    "XM7163",
    "XM7170",
    "XM7263",
    "XM7270",
    "XM7355",
    "XM7370",
    "XM9145",
    "XM9155",
    "XM9165",
  ],
  xs: [
    "XS364",
    "XS463",
    "XS466",
    "XS652DE",
    "XS654DE",
    "XS656DE",
    "XS658DE",
    "XS748",
    "XS795",
    "XS796",
    "XS798",
    "XS860",
    "XS862",
    "XS864",
    "XS925",
    "XS950",
    "XS955",
  ],
  variants: [
    "B2236dw",
    "B2338dw",
    "B2442dw",
    "B2546dw",
    "B2650dw",
    "B2865dw",
    "B3340dw",
    "B3442dw",
    "MB2236adw",
    "MB2236i",
    "MB2236adwe",
    "MB2338adw",
    "MB2442adwe",
    "MB2546adwe",
    "MB2546adwde",
    "MB2650adwe",
    "MB3442adw",
    "MC2325adw",
    "MC2425adw",
    "MC2535adwe",
    "MC2640adwe",
    "MC3224adwe",
    "MC3224i",
    "MS321dn",
    "MS331dn",
    "MS421dn",
    "MS421dw",
    "MS431dn",
    "MS431dw",
    "MS521dn",
    "MS621dn",
    "MS622de",
    "MS725dvn",
    "MS821dn",
    "MS821n",
    "MS822de",
    "MS823dn",
    "MS823n",
    "MS825dn",
    "MS826de",
    "MS911de",
    "MX521ade",
    "MX521de",
    "MX522ddhe",
    "MX622ade",
    "MX622adhe",
    "MX721ade",
    "MX721adhe",
    "MX722ade",
    "MX722adhe",
    "MX822ade",
    "MX822adte",
    "MX822adxe",
    "MX826ade",
    "MX826adxe",
    "MX826adtfe",
    "MX910de",
    "MX910dhe",
    "MX911de",
    "MX911dte",
    "MX912de",
    "MX931dse",
    "MX953de",
    "MX953dhe",
    "XC4143",
    "XC4150",
    "XC4153",
    "XC4240",
    "XC4342",
    "XC4352",
    "XC6152de",
    "XC6153de",
    "XC8160",
    "XC8163",
    "XC9225",
    "XC9235",
    "XC9245",
    "XC9255",
    "XC9265",
    "XC9325",
    "XC9335",
    "XC9445",
    "XC9455",
    "XC9465",
    "XC9525",
    "XC9535",
    "XC9635",
    "XC9645",
    "XC9655",
    "XM3250",
    "XM5365",
    "XM5370",
    "XM7355",
    "XM7355b",
    "XM7370",
    "XM9145",
    "XM9155",
    "XM9165",
  ],
};
const samsungCatalogGroups: Record<string, string[]> = {
  cjx: ["CJX-1000", "CJX-1050W", "CJX-2000FW"],
  clp: [
    "CLP-300",
    "CLP-300N",
    "CLP-300NG",
    "CLP-310",
    "CLP-310N",
    "CLP-315",
    "CLP-315N",
    "CLP-315W",
    "CLP-320",
    "CLP-320N",
    "CLP-325",
    "CLP-325N",
    "CLP-325W",
    "CLP-360",
    "CLP-360N",
    "CLP-360ND",
    "CLP-365",
    "CLP-365W",
    "CLP-410",
    "CLP-415N",
    "CLP-415NW",
    "CLP-500",
    "CLP-500N",
    "CLP-510",
    "CLP-510N",
    "CLP-510NG",
    "CLP-510R",
    "CLP-511G",
    "CLP-515",
    "CLP-515N",
    "CLP-600",
    "CLP-600N",
    "CLP-600NG",
    "CLP-610ND",
    "CLP-620",
    "CLP-620ND",
    "CLP-650",
    "CLP-650N",
    "CLP-660N",
    "CLP-660ND",
    "CLP-670",
    "CLP-670N",
    "CLP-670ND",
    "CLP-680",
    "CLP-680DW",
    "CLP-680ND",
    "CLP-770ND",
    "CLP-775N",
    "CLP-775ND",
  ],
  clx: [
    "CLX-2160",
    "CLX-2160N",
    "CLX-3160FN",
    "CLX-3160N",
    "CLX-3170FN",
    "CLX-3170N",
    "CLX-3175",
    "CLX-3175FN",
    "CLX-3175FW",
    "CLX-3175N",
    "CLX-3180",
    "CLX-3185",
    "CLX-3185FN",
    "CLX-3185FW",
    "CLX-3185N",
    "CLX-3185W",
    "CLX-3300",
    "CLX-3305",
    "CLX-3305FN",
    "CLX-3305FW",
    "CLX-3305W",
    "CLX-4195FN",
    "CLX-4195FW",
    "CLX-4195N",
    "CLX-6200ND",
    "CLX-6220FX",
    "CLX-6240FX",
    "CLX-6250FX",
    "CLX-6260FD",
    "CLX-6260FR",
    "CLX-6260FW",
    "CLX-6260ND",
    "CLX-8385N",
    "CLX-8385ND",
    "CLX-8385NX",
    "CLX-8640ND",
    "CLX-8641ND",
    "CLX-8642ND",
    "CLX-8650ND",
    "CLX-8651ND",
    "CLX-8652ND",
    "CLX-9201",
    "CLX-9201N",
    "CLX-9201NA",
    "CLX-9250ND",
    "CLX-9251",
    "CLX-9251N",
    "CLX-9251NA",
    "CLX-9252NA",
    "CLX-9301",
    "CLX-9301N",
    "CLX-9301NA",
    "CLX-9350ND",
    "CLX-9352NA",
  ],
  ml: [
    "ML-1010",
    "ML-1010H",
    "ML-1020M",
    "ML-1210",
    "ML-1210H",
    "ML-1210SF",
    "ML-1210Z",
    "ML-1220M",
    "ML-1220MR",
    "ML-1250",
    "ML-1250Z",
    "ML-1410",
    "ML-1430",
    "ML-1440",
    "ML-1450",
    "ML-1450G",
    "ML-1451N",
    "ML-1500",
    "ML-1500B",
    "ML-1510",
    "ML-1510B",
    "ML-1510P",
    "ML-1515",
    "ML-1520",
    "ML-1520P",
    "ML-1610",
    "ML-1610R",
    "ML-1615",
    "ML-1620",
    "ML-1625",
    "ML-1625R",
    "ML-1630",
    "ML-1630W",
    "ML-1640",
    "ML-1641",
    "ML-1645",
    "ML-1660",
    "ML-1660N",
    "ML-1665",
    "ML-1666",
    "ML-1670",
    "ML-1672",
    "ML-1674",
    "ML-1675",
    "ML-1678",
    "ML-1710",
    "ML-1710D",
    "ML-1710P",
    "ML-1710PD",
    "ML-1720",
    "ML-1730",
    "ML-1740",
    "ML-1745",
    "ML-1750",
    "ML-1750G",
    "ML-1755",
    "ML-1757",
    "ML-1760G",
    "ML-1860",
    "ML-1865",
    "ML-1865W",
    "ML-1910",
    "ML-1911",
    "ML-1915",
    "ML-1915DSP",
    "ML-2010",
    "ML-2010L",
    "ML-2010P",
    "ML-2010PR",
    "ML-2010R",
    "ML-2015",
    "ML-2020",
    "ML-2150",
    "ML-2150G",
    "ML-2151N",
    "ML-2152W",
    "ML-2155N",
    "ML-2160",
    "ML-2161",
    "ML-2162",
    "ML-2164",
    "ML-2164W",
    "ML-2165",
    "ML-2165W",
    "ML-2168",
    "ML-2240",
    "ML-2241",
    "ML-2250",
    "ML-2250G",
    "ML-2250M",
    "ML-2251N",
    "ML-2251NP",
    "ML-2251NXAA",
    "ML-2252W",
    "ML-2254",
    "ML-2450",
    "ML-2450P",
    "ML-2451",
    "ML-2451N",
    "ML-2510",
    "ML-2520",
    "ML-2525",
    "ML-2525W",
    "ML-2526",
    "ML-2540",
    "ML-2540R",
    "ML-2545",
    "ML-2550",
    "ML-2550S",
    "ML-2551",
    "ML-2551N",
    "ML-2551NP",
    "ML-2551NS",
    "ML-2551S",
    "ML-2552W",
    "ML-2555G",
    "ML-2557",
    "ML-2570",
    "ML-2570G",
    "ML-2571N",
    "ML-2580N",
    "ML-2581N",
    "ML-2581ND",
    "ML-2850",
    "ML-2850D",
    "ML-2850DR",
    "ML-2851ND",
    "ML-2851NDL",
    "ML-2851NDR",
    "ML-2853D",
    "ML-2855",
    "ML-2900",
    "ML-2950ND",
    "ML-2950NDR",
    "ML-2951D",
    "ML-2955DW",
    "ML-2955FW",
    "ML-2955ND",
    "ML-3310",
    "ML-3310D",
    "ML-3310ND",
    "ML-3312ND",
    "ML-3470D",
    "ML-3471N",
    "ML-3471ND",
    "ML-3475D",
    "ML-3475ND",
    "ML-3710",
    "ML-3710D",
    "ML-3710DW",
    "ML-3710N",
    "ML-3710ND",
    "ML-3712DW",
    "ML-3712ND",
    "ML-3750N",
    "ML-3750ND",
    "ML-3753ND",
    "ML-4050",
    "ML-4050N",
    "ML-4050ND",
    "ML-4050NG",
    "ML-4051N",
    "ML-4055N",
    "ML-4300",
    "ML-4300C",
    "ML-4300I",
    "ML-4500",
    "ML-4510",
    "ML-4510ND",
    "ML-4512ND",
    "ML-4550",
    "ML-4551",
    "ML-4551N",
    "ML-4551ND",
    "ML-4551NDR",
    "ML-4551NG",
    "ML-4551NJ",
    "ML-4551NR",
    "ML-4551NRT",
    "ML-4552N",
    "ML-4555N",
    "ML-4600",
    "ML-4606",
    "ML-4623",
    "ML-5000",
    "ML-5000A",
    "ML-5000G",
    "ML-5010",
    "ML-5010ND",
    "ML-5012ND",
    "ML-5015",
    "ML-5015ND",
    "ML-5017ND",
    "ML-5050G",
    "ML-5050GC",
    "ML-5055G",
    "ML-5080I",
    "ML-5100",
    "ML-5100A",
    "ML-5200",
    "ML-5200A",
    "ML-5200AC",
    "ML-5200AI",
    "ML-5300A",
    "ML-5300AC",
    "ML-5300AI",
    "ML-5500",
    "ML-5510",
    "ML-5510N",
    "ML-5510ND",
    "ML-5515ND",
    "ML-6040",
    "ML-6060",
    "ML-6060N",
    "ML-6060S",
    "ML-6510",
    "ML-6510N",
    "ML-6510ND",
    "ML-6515ND",
    "ML-808",
  ],
  msys: [
    "Msys-750",
    "Msys-755P",
    "Msys-830",
    "Msys-835P",
    "Msys-5100",
    "Msys-5150",
  ],
  multixpress: [
    "MultiXpress-6322DN",
    "MultiXpress-6345N",
    "MultiXpress-6545N",
    "MultiXpress-6545NX",
    "MultiXpress-6555N",
    "MultiXpress-6555NX",
    "MultiXpress-8030ND",
    "MultiXpress-8040ND",
    "MultiXpress-8123N",
    "MultiXpress-8123NA",
    "MultiXpress-8128N",
    "MultiXpress-8128NA",
    "MultiXpress-8128NX",
    "MultiXpress-C8385N",
    "MultiXpress-C8385ND",
    "MultiXpress-C8385NX",
    "MultiXpress-C8640ND",
    "MultiXpress-C8641ND",
    "MultiXpress-C8642ND",
    "MultiXpress-C8650ND",
    "MultiXpress-C8651ND",
    "MultiXpress-C8652ND",
    "MultiXpress-C9201",
    "MultiXpress-C9201N",
    "MultiXpress-C9201NA",
    "MultiXpress-C9251",
    "MultiXpress-C9251N",
    "MultiXpress-C9251NA",
    "MultiXpress-C9301",
    "MultiXpress-C9301N",
    "MultiXpress-C9301NA",
    "MultiXpress-K3250NR",
    "MultiXpress-K3300NR",
    "MultiXpress-X3200NR",
    "MultiXpress-X3220NR",
    "MultiXpress-X3280NR",
    "MultiXpress-X4220RX",
    "MultiXpress-X4250LX",
    "MultiXpress-X4300LX",
    "MultiXpress-X7400GX",
    "MultiXpress-X7400LX",
    "MultiXpress-X7500GX",
    "MultiXpress-X7500LX",
    "MultiXpress-X7600GX",
    "MultiXpress-X7600LX",
    "MultiXpress-M4370LX",
    "MultiXpress-M5360RX",
    "MultiXpress-M5370LX",
  ],
  proxpress: [
    "ProXpress-C2620DW",
    "ProXpress-C2670FW",
    "ProXpress-C2680FX",
    "ProXpress-C3010ND",
    "ProXpress-C3060FR",
    "ProXpress-C3060ND",
    "ProXpress-C4010N",
    "ProXpress-C4010ND",
    "ProXpress-C4060FD",
    "ProXpress-C4060FX",
    "ProXpress-C4060N",
    "ProXpress-C4060ND",
    "ProXpress-M3320ND",
    "ProXpress-M3325ND",
    "ProXpress-M3370FD",
    "ProXpress-M3375FD",
    "ProXpress-M3820D",
    "ProXpress-M3820DW",
    "ProXpress-M3820ND",
    "ProXpress-M3825D",
    "ProXpress-M3825DW",
    "ProXpress-M3825ND",
    "ProXpress-M3870FD",
    "ProXpress-M3870FW",
    "ProXpress-M3875FD",
    "ProXpress-M3875FW",
    "ProXpress-M4020D",
    "ProXpress-M4020ND",
    "ProXpress-M4020NX",
    "ProXpress-M4025ND",
    "ProXpress-M4025NX",
    "ProXpress-M4030ND",
    "ProXpress-M4070FR",
    "ProXpress-M4070FX",
    "ProXpress-M4075FR",
    "ProXpress-M4075FW",
    "ProXpress-M4075FX",
    "ProXpress-M4080FX",
    "ProXpress-M4530ND",
    "ProXpress-M4530NX",
    "ProXpress-M4560FX",
    "ProXpress-M4580FX",
    "ProXpress-M4583FX",
  ],
  scx: [
    "SCX-2855",
    "SCX-3000",
    "SCX-3200",
    "SCX-3200W",
    "SCX-3205",
    "SCX-3205W",
    "SCX-3400",
    "SCX-3400F",
    "SCX-3401",
    "SCX-3405",
    "SCX-3405F",
    "SCX-3405FW",
    "SCX-3405W",
    "SCX-4016",
    "SCX-4100",
    "SCX-4116",
    "SCX-4200",
    "SCX-4200F",
    "SCX-4200R",
    "SCX-4214F",
    "SCX-4216F",
    "SCX-4216FN",
    "SCX-4300",
    "SCX-4321",
    "SCX-4500",
    "SCX-4500W",
    "SCX-4520",
    "SCX-4521F",
    "SCX-4521FR",
    "SCX-4600FN",
    "SCX-4610",
    "SCX-4623F",
    "SCX-4623FN",
    "SCX-4623FW",
    "SCX-4650F",
    "SCX-4650N",
    "SCX-4652F",
    "SCX-4655F",
    "SCX-4655FN",
    "SCX-4655FW",
    "SCX-4705FN",
    "SCX-4720F",
    "SCX-4720FG",
    "SCX-4720FN",
    "SCX-4725F",
    "SCX-4725FN",
    "SCX-4726FN",
    "SCX-4727FD",
    "SCX-4728FD",
    "SCX-4728FW",
    "SCX-4729FD",
    "SCX-4729FW",
    "SCX-4729FWX",
    "SCX-4824FN",
    "SCX-4825",
    "SCX-4825FN",
    "SCX-4828FN",
    "SCX-4833",
    "SCX-4833FD",
    "SCX-4833FR",
    "SCX-5635HN",
    "SCX-5637",
    "SCX-5637F",
    "SCX-5637FN",
    "SCX-5637FR",
    "SCX-5638FN",
    "SCX-5639",
    "SCX-5737",
    "SCX-5737FW",
    "SCX-5739FW",
    "SCX-5835FN",
    "SCX-5835NX",
    "SCX-5935FN",
    "SCX-5935NX",
    "SCX-6120",
    "SCX-6120N",
    "SCX-6122DN",
    "SCX-6122FN",
    "SCX-6220",
    "SCX-6320F",
    "SCX-6322DN",
    "SCX-6345N",
    "SCX-6520",
    "SCX-6520F",
    "SCX-6520FN",
    "SCX-6520FNG",
    "SCX-6520NG",
    "SCX-6545N",
    "SCX-6545NX",
    "SCX-6555N",
    "SCX-6555NX",
    "SCX-8030ND",
    "SCX-8040ND",
    "SCX-8123N",
    "SCX-8123NA",
    "SCX-8128N",
    "SCX-8128NA",
    "SCX-8128NX",
  ],
  sf: [
    "SF-5100",
    "SF-5100P",
    "SF-515",
    "SF-530",
    "SF-531",
    "SF-531P",
    "SF-535E",
    "SF-560",
    "SF-560PR",
    "SF-560R",
    "SF-565P",
    "SF-565PR",
    "SF-650",
    "SF-650P",
    "SF-6800",
    "SF-6800P",
    "SF-6900",
    "SF-6900I",
    "SF-750",
    "SF-755P",
    "SF-760P",
    "SF-830",
    "SF-835P",
  ],
  sl_c: [
    "SL-C460W",
    "SL-C480",
    "SL-C480FN",
    "SL-C480FW",
    "SL-C480W",
    "SL-C430",
    "SL-C430W",
    "SL-C460FW",
    "SL-C467W",
    "SL-C483",
    "SL-C483FW",
    "SL-C483W",
  ],
  sl_m: [
    "SL-M2620",
    "SL-M2620D",
    "SL-M2620ND",
    "SL-M2625",
    "SL-M2625D",
    "SL-M2625F",
    "SL-M2625FN",
    "SL-M2625N",
    "SL-M2626",
    "SL-M2675FN",
    "SL-M2820D",
    "SL-M2820DW",
    "SL-M2820ND",
    "SL-M2826",
    "SL-M2870FD",
    "SL-M2870FW",
    "SL-M2871FW",
    "SL-M2876",
    "SL-M3320ND",
    "SL-M3370FD",
    "SL-M3375FD",
    "SL-M3820D",
    "SL-M3820DW",
    "SL-M3820ND",
    "SL-M3825D",
    "SL-M3825ND",
    "SL-M3870FD",
    "SL-M3870FW",
    "SL-M3875FW",
  ],
  sl_x: ["SL-X7500GX", "SL-X7500LX", "SL-X7600GX", "SL-X7600LX"],
  xpress_c: [
    "Xpress-C1810W",
    "Xpress-C1860",
    "Xpress-C1860FW",
    "Xpress-C410W",
    "Xpress-C430",
    "Xpress-C430W",
    "Xpress-C432",
    "Xpress-C432W",
    "Xpress-C433",
    "Xpress-C433W",
    "Xpress-C460FW",
    "Xpress-C460W",
    "Xpress-C467W",
    "Xpress-C480",
    "Xpress-C480FN",
    "Xpress-C480FW",
    "Xpress-C480W",
    "Xpress-C482",
    "Xpress-C482FW",
    "Xpress-C483",
    "Xpress-C483FW",
    "Xpress-C483W",
  ],
  xpress_m: [
    "Xpress-M2020",
    "Xpress-M2020W",
    "Xpress-M2021",
    "Xpress-M2021W",
    "Xpress-M2022",
    "Xpress-M2022W",
    "Xpress-M2026",
    "Xpress-M2026W",
    "Xpress-M2070",
    "Xpress-M2070F",
    "Xpress-M2070FW",
    "Xpress-M2070W",
    "Xpress-M2071FH",
    "Xpress-M2071FW",
    "Xpress-M2071HW",
    "Xpress-M2071W",
    "Xpress-M2078",
    "Xpress-M2078F",
    "Xpress-M2078FW",
    "Xpress-M2078W",
    "Xpress-M2620",
    "Xpress-M2620D",
    "Xpress-M2620ND",
    "Xpress-M2625",
    "Xpress-M2625D",
    "Xpress-M2625F",
    "Xpress-M2625FN",
    "Xpress-M2625N",
    "Xpress-M2626",
    "Xpress-M2675F",
    "Xpress-M2675FN",
    "Xpress-M2676",
    "Xpress-M2820D",
    "Xpress-M2820DW",
    "Xpress-M2820ND",
    "Xpress-M2825DW",
    "Xpress-M2825ND",
    "Xpress-M2826",
    "Xpress-M2830DW",
    "Xpress-M2835DW",
    "Xpress-M2870FD",
    "Xpress-M2870FW",
    "Xpress-M2871FW",
    "Xpress-M2875DW",
    "Xpress-M2875FD",
    "Xpress-M2875FW",
    "Xpress-M2875ND",
    "Xpress-M2876",
    "Xpress-M2885",
    "Xpress-M2885FW",
  ],
  other: [
    "Myjet-1000",
    "Qwiklaser-6100",
    "Qwiklaser-6100N",
    "SRP-270",
    "SRP-275AG",
  ],
};

const addExtendedPrinterModels = (
  brand: string,
  groups: Record<string, string[]>,
  sourceUrls: string[],
  describe: (
    model: string,
    group: string,
  ) => {
    technology: string;
    deviceType: string;
    colorMode: string;
    printFormat: string;
  },
) => {
  const sourceUrl = sourceUrls.join(" | ");
  const models = new Map<string, { model: string; group: string }>();
  for (const [group, entries] of Object.entries(groups))
    for (const rawModel of entries) {
      const model = rawModel.trim();
      if (model && !models.has(model.toLocaleLowerCase("en")))
        models.set(model.toLocaleLowerCase("en"), { model, group });
    }
  for (const { model, group } of models.values()) {
    const details = describe(model, group);
    const aliases = [
      ...new Set([
        model,
        `${brand} ${model}`,
        model.replace(/-/g, " "),
        model.replace(/[\s-]/g, ""),
      ]),
    ].join(" | ");
    const notes = `Модель ${brand} внесена в справочник по каталогу производителя/каталогам моделей. Тип печати и устройства определены по серии. Совместимость с расходными материалами отдельно не подтверждалась.`;
    db.run(
      "INSERT OR IGNORE INTO printer_models(brand,model,technology,notes,created_at,updated_at,aliases,device_type,color_mode,print_format,source_url,verified_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)",
      [
        brand,
        model,
        details.technology,
        notes,
        extendedModelCatalogVerifiedAt,
        extendedModelCatalogVerifiedAt,
        aliases,
        details.deviceType,
        details.colorMode,
        details.printFormat,
        sourceUrl,
        extendedModelCatalogVerifiedAt,
      ],
    );
    db.run(
      "UPDATE printer_models SET aliases=CASE WHEN trim(aliases)='' THEN ? ELSE aliases END,notes=CASE WHEN trim(notes)='' THEN ? ELSE notes END,device_type=CASE WHEN trim(device_type)='' THEN ? ELSE device_type END,color_mode=CASE WHEN trim(color_mode)='' THEN ? ELSE color_mode END,print_format=CASE WHEN trim(print_format)='' THEN ? ELSE print_format END,source_url=CASE WHEN trim(source_url)='' THEN ? ELSE source_url END,verified_at=CASE WHEN trim(verified_at)='' THEN ? ELSE verified_at END WHERE lower(brand)=lower(?) AND lower(model)=lower(?)",
      [
        aliases,
        notes,
        details.deviceType,
        details.colorMode,
        details.printFormat,
        sourceUrl,
        extendedModelCatalogVerifiedAt,
        brand,
        model,
      ],
    );
  }
  return models.size;
};

const epsonDescribe = (model: string, group: string) => {
  const code = model.toUpperCase();
  const laser = group === "laser" || /^(AL-|MX20)/.test(code);
  const matrix = group === "matrix" || /^(LX-|FX-|LQ-)/.test(code);
  const mono =
    group === "ecotank_mono" ||
    group === "m_series" ||
    /^ET-M(11|12|14|15|20|21|31)/.test(code) ||
    /^WF-M/.test(code);
  const printerOnly = new Set([
    "ET-1810",
    "ET-18100",
    "ET-14000",
    "ET-M1100",
    "ET-M1120",
    "ET-M1140",
    "ET-M1170",
    "ET-M1170U",
    "ET-M1180",
    "ET-M1180B",
    "M1050",
    "M1120",
    "M1170",
    "M1180",
    "L100",
    "L110",
    "L120",
    "L1250",
    "L1270",
    "L130",
    "L132",
    "L1300",
    "L1800",
    "L18050",
    "L800",
    "L805",
    "L8050",
    "L810",
    "WF-100",
    "WF-110",
    "WF-2010",
    "WF-2010W",
    "WF-2110",
    "WF-3010",
    "WF-7010",
    "WF-7015",
    "WF-7110",
    "WF-7110DTW",
    "WF-7210",
    "WF-5110",
    "WF-5190",
    "WF-6090",
    "WF-8010",
    "WF-8090",
    "WF-7310",
    "WF-C8190",
    "XP-55",
    "XP-65",
    "XP-15000",
  ]);
  const type =
    matrix ||
    group === "surecolor" ||
    group === "stylus_pro" ||
    (group === "wide_format" && code.startsWith("SURECOLOR-")) ||
    printerOnly.has(code)
      ? "Принтер"
      : /^(AL-CX|AL-MX|MX20)/.test(code) || /^(ET-|L|WF-|XP-|M)/.test(code)
        ? "МФУ"
        : "Принтер";
  const largeFormat =
    group === "surecolor" ||
    group === "stylus_pro" ||
    (group === "wide_format" && code.startsWith("SURECOLOR-")) ||
    [
      "L1300",
      "L1455",
      "L1800",
      "L18050",
      "WF-7110",
      "WF-7210",
      "WF-7515",
      "WF-7525",
      "WF-7610",
      "WF-7620",
      "WF-7710",
      "WF-7711",
      "WF-7715",
      "WF-7720",
    ].includes(code);
  return {
    technology: laser ? "Лазерный" : matrix ? "Матричный" : "Струйный",
    deviceType: type,
    colorMode: mono || laser || matrix ? "Чёрно-белый" : "Цветной",
    printFormat: largeFormat ? "A3+" : "A4",
  };
};

const lexmarkDescribe = (model: string) => {
  const code = model.toUpperCase();
  const color = /^(C\d|CS|CX|MC|XC)/.test(code);
  const mfp = /^(CX|MB|MC|MX|XC|XM|XS)/.test(code);
  const a3 = /^(XC|CX9|C9235|CS963)/.test(code);
  return {
    technology: "Лазерный",
    deviceType: mfp ? "МФУ" : "Принтер",
    colorMode: color ? "Цветной" : "Чёрно-белый",
    printFormat: a3 ? "A3" : "A4",
  };
};

const samsungDescribe = (model: string) => {
  const code = model.toUpperCase();
  const color =
    /^(CJX|CLP|CLX|SL-C|SL-X|XPRESS-C|XPRESS-SL-C|PROXPRESS-C|MULTIXPRESS-C|MULTIXPRESS-X)/.test(
      code,
    );
  const inkjet = /^CJX/.test(code) || /^Myjet/.test(model);
  const matrix = /^(SRP|ER-)/.test(code);
  const mfp =
    /^(CLX|SCX|MultiXpress|Xpress-C(?!410|430|432|433)|Xpress-M(2070|2071|2078|2625|2675|2676|2825|2826|2830|2835|2870|2871|2875|2876|2885)|ProXpress-C|ProXpress-M(337|387|407|408|456|458)|SL-M(2675|2870|2871|3375|3870|3875)|SL-C(?!430))/.test(
      model,
    );
  const largeFormat =
    /^(MultiXpress|SL-X)/.test(model) || /^(CLX-8|CLX-9|SCX-8)/.test(code);
  const monoFax = /^SF/.test(code);
  return {
    technology: matrix ? "Матричный" : inkjet ? "Струйный" : "Лазерный",
    deviceType: mfp ? "МФУ" : matrix ? "Принтер" : monoFax ? "Факс" : "Принтер",
    colorMode: color ? "Цветной" : "Чёрно-белый",
    printFormat: largeFormat ? "A3" : "A4",
  };
};

if (
  !one("SELECT version FROM schema_migrations WHERE version=?", [
    extendedModelCatalogVersion,
  ])
) {
  db.run("BEGIN");
  try {
    addExtendedPrinterModels(
      "Epson",
      epsonCatalogGroups,
      [
        epsonModelCatalogSource,
        epsonLegacyCatalogSource,
        epsonBusinessCatalogSource,
      ],
      epsonDescribe,
    );
    addExtendedPrinterModels(
      "Lexmark",
      lexmarkCatalogGroups,
      [lexmarkModelCatalogSource],
      lexmarkDescribe,
    );
    addExtendedPrinterModels(
      "Samsung",
      samsungCatalogGroups,
      [samsungModelCatalogSource],
      samsungDescribe,
    );
    db.run("INSERT INTO schema_migrations(version) VALUES (?)", [
      extendedModelCatalogVersion,
    ]);
    db.run("COMMIT");
    persist();
  } catch (e) {
    try {
      db.run("ROLLBACK");
    } catch {}
    throw e;
  }
}

if (
  !one(
    "SELECT version FROM schema_migrations WHERE version='printer-placement-categories-2'",
  )
) {
  for (const r of all("SELECT id,name FROM rooms"))
    if (isPrinterPlacementForbidden(r.name))
      db.run("UPDATE rooms SET printer_placement_allowed=0 WHERE id=?", [r.id]);
  db.run(
    "INSERT INTO schema_migrations(version) VALUES ('printer-placement-categories-2')",
  );
  persist();
}
if (
  !one(
    "SELECT version FROM schema_migrations WHERE version='printer-placement-types-1'",
  )
) {
  const blocked = [
    "туалет",
    "вахта",
    "поствахты",
    "вестибюль",
    "буфетраздаточная",
    "холл",
    "гардероб",
    "музей",
    "переход",
    "залзаседаний",
    "подсобноепомещение",
  ];
  for (const r of all("SELECT id,name FROM rooms"))
    if (blocked.includes(normalized(r.name)))
      db.run("UPDATE rooms SET printer_placement_allowed=0 WHERE id=?", [r.id]);
  db.run(
    "INSERT INTO schema_migrations(version) VALUES ('printer-placement-types-1')",
  );
  persist();
}
// Additive wing/plan migration. Existing room and equipment IDs are retained.
if (!one("SELECT version FROM schema_migrations WHERE version='upm-plans-1'")) {
  db.run("BEGIN");
  try {
    for (const b of all("SELECT id FROM buildings"))
      db.run(
        "INSERT OR IGNORE INTO building_sections(id,building_id,name) VALUES (?,?,?)",
        [Number(b.id) === 1 ? "main" : "main-" + b.id, b.id, "Основная часть"],
      );
    for (const f of all("SELECT id,building_id,number FROM floors")) {
      const sid =
        Number(f.building_id) === 1 ? "main" : "main-" + f.building_id;
      db.run("UPDATE rooms SET section_id=? WHERE floor_id=?", [sid, f.id]);
      db.run(
        "INSERT OR IGNORE INTO floor_plans(id,section_id,floor_number,title) VALUES (?,?,?,?)",
        [`${sid}-f${f.number}`, sid, f.number, `${f.number} этаж`],
      );
    }
    db.run(
      "INSERT OR IGNORE INTO building_sections(id,building_id,name) SELECT 'upm',id,'УПМ' FROM buildings WHERE name='Корпус 1'",
    );
    for (const f of [1, 2])
      db.run(
        "INSERT OR IGNORE INTO floor_plans(id,section_id,floor_number,title) VALUES (?,?,?,?)",
        ["upm-f" + f, "upm", f, f + " этаж · УПМ"],
      );
    const names1 = [
      "Склад",
      "Склад",
      "Учебный класс",
      "Склад",
      "Склад",
      "Склад",
      "Туалет",
      "Кабинет вводного инструктажа",
      "Сварочная мастерская",
      "Склад",
      "Механический цех",
      "Препараторская",
      "Облицовочная и каменная мастерская",
      "Гардероб",
      "Зав. мастерских",
      "Гардероб",
      "Слесарная мастерская",
      "",
    ];
    const names2 = [
      "Музей",
      "Процессы и аппараты",
      "Кабинет №29а",
      "Музей",
      "Препараторская",
      "Спец. дисциплины",
      "Культ. организатор",
      "Переход",
      "Спец. дисциплины",
      "Подсобное помещение",
      "Препараторская",
      "Химия",
      "Лаборатория",
      "Бытовка",
      "Спец. дисциплины",
      "Препараторская",
      "Спец. дисциплины",
      "Препараторская",
      "Спец. дисциплины",
      "Препараторская",
      "Подсобное помещение",
      "Препараторская",
      "Спец. дисциплины",
    ];
    for (const [f, names] of [
      [1, names1],
      [2, names2],
    ] as [number, string[]][]) {
      const fid = one(
        "SELECT id FROM floors WHERE building_id=(SELECT id FROM buildings WHERE name=?) AND number=?",
        ["Корпус 1", f],
      ).id;
      for (let i = 0; i < names.length; i++) {
        const num = String(i + 1),
          key = `upm-f${f}-${num}`;
        if (!one("SELECT id FROM rooms WHERE map_key=?", [key]))
          db.run(
            "INSERT INTO rooms(floor_id,number,name,map_key,section_id) VALUES (?,?,?,?,?)",
            [fid, "УПМ-" + num, names[i], key, "upm"],
          );
      }
    }
    const blocked = [
      "туалет",
      "вахта",
      "пост вахты",
      "вестибюль",
      "буфет-раздаточная",
      "холл",
      "гардероб",
      "музей",
      "переход",
      "зал заседаний",
      "подсобное помещение",
    ];
    for (const r of all("SELECT id,name FROM rooms"))
      if (
        blocked.some(
          (n) =>
            normalized(r.name) === normalized(n) ||
            normalized(r.name).includes(normalized(n)),
        )
      )
        db.run("UPDATE rooms SET printer_placement_allowed=0 WHERE id=?", [
          r.id,
        ]);
    const main4 = one("SELECT id FROM rooms WHERE map_key='room-b1-f2-04'");
    const upm8 = one("SELECT id FROM rooms WHERE map_key='upm-f2-8'");
    if (main4 && upm8) {
      db.run(
        "INSERT OR IGNORE INTO plan_transitions(source_plan_id,source_room_id,target_plan_id,target_room_id) VALUES (?,?,?,?)",
        ["main-f2", main4.id, "upm-f2", upm8.id],
      );
      db.run(
        "INSERT OR IGNORE INTO plan_transitions(source_plan_id,source_room_id,target_plan_id,target_room_id) VALUES (?,?,?,?)",
        ["upm-f2", upm8.id, "main-f2", main4.id],
      );
    }
    db.run("INSERT INTO schema_migrations(version) VALUES ('upm-plans-1')");
    db.run("COMMIT");
  } catch (e) {
    db.run("ROLLBACK");
    throw e;
  }
}
const logCatalog = (
  type: string,
  id: number,
  event: string,
  details: string,
  source = "",
) =>
  db.run(
    "INSERT INTO catalog_history(entity_type,entity_id,event_type,details,source_url) VALUES (?,?,?,?,?)",
    [type, id, event, details, source],
  );
for (const [table, type, nameExpr] of [
  ["printer_models", "model", "NEW.brand||' '||NEW.model"],
  ["cartridges", "cartridge", "NEW.manufacturer||' '||NEW.name"],
  [
    "compatibility",
    "compatibility",
    "NEW.cartridge_id||' → '||NEW.printer_model_id",
  ],
  ["manufacturers", "manufacturer", "NEW.name"],
] as const) {
  db.run(
    `CREATE TRIGGER IF NOT EXISTS ${table}_catalog_created AFTER INSERT ON ${table} BEGIN INSERT INTO catalog_history(entity_type,entity_id,event_type,details,source_url) VALUES ('${type}',NEW.id,'created',${nameExpr},${table === "printer_models" ? "NEW.source_url" : table === "cartridges" ? "NEW.source_url" : table === "compatibility" ? "NEW.compatibility_source" : "''"}); END`,
  );
  db.run(
    `CREATE TRIGGER IF NOT EXISTS ${table}_catalog_updated AFTER UPDATE ON ${table} BEGIN INSERT INTO catalog_history(entity_type,entity_id,event_type,details,source_url) VALUES ('${type}',NEW.id,'updated',${nameExpr},${table === "printer_models" ? "NEW.source_url" : table === "cartridges" ? "NEW.source_url" : "''"}); END`,
  );
  db.run(
    `CREATE TRIGGER IF NOT EXISTS ${table}_catalog_deleted AFTER DELETE ON ${table} BEGIN INSERT INTO catalog_history(entity_type,entity_id,event_type,details) VALUES ('${type}',OLD.id,'deleted',${table === "printer_models" ? "OLD.brand||' '||OLD.model" : table === "cartridges" ? "OLD.manufacturer||' '||OLD.name" : table === "manufacturers" ? "OLD.name" : "OLD.cartridge_id||' → '||OLD.printer_model_id"}); END`,
  );
}
// Add the required room structure once, without ever resetting existing records.
if (!one("SELECT id FROM buildings LIMIT 1")) {
  db.run("INSERT INTO buildings(name) VALUES ('Корпус 1'),('Корпус 2')");
  const buildings = all("SELECT * FROM buildings");
  for (const b of buildings) {
    const floors = Number(b.id) === 1 ? [0, 1, 2, 3, 4] : [1, 2, 3];
    for (const n of floors) {
      db.run("INSERT INTO floors(building_id,number) VALUES (?,?)", [b.id, n]);
      const f = one("SELECT id FROM floors WHERE building_id=? AND number=?", [
        b.id,
        n,
      ]);
      const start = n === 0 ? 20 : n * 100 + 1;
      for (let i = 0; i < 10; i++)
        db.run("INSERT INTO rooms(floor_id,number,name) VALUES (?,?,?)", [
          f.id,
          String(start + i),
          "",
        ]);
    }
  }
  persist();
}
// Map the existing corpus 2 plans onto stable database room IDs without altering room data.
let mapChanged = false;
const building2 = one("SELECT id FROM buildings WHERE name='Корпус 2'");
for (const [floorNumber, plan] of Object.entries(floorPlans)) {
  const floorRow = one(
    "SELECT id FROM floors WHERE building_id=? AND number=?",
    [building2.id, Number(floorNumber)],
  );
  if (!floorRow) continue;
  const rows = all(
    "SELECT * FROM rooms WHERE floor_id=? ORDER BY CAST(number AS INTEGER),id",
    [floorRow.id],
  );
  for (const spec of plan.rooms) {
    if (rows.some((r: any) => r.map_key === spec.key)) continue;
    const available = rows.find((r: any) => !r.map_key);
    if (available) {
      db.run("UPDATE rooms SET map_key=? WHERE id=?", [spec.key, available.id]);
      available.map_key = spec.key;
      mapChanged = true;
    } else {
      const max =
        one(
          "SELECT MAX(CAST(number AS INTEGER)) n FROM rooms WHERE floor_id=?",
          [floorRow.id],
        )?.n || 0;
      db.run(
        "INSERT INTO rooms(floor_id,number,name,map_key) VALUES (?,?,?,?)",
        [floorRow.id, String(Number(max) + 1), spec.name, spec.key],
      );
      rows.push(one("SELECT * FROM rooms WHERE id=last_insert_rowid()"));
      mapChanged = true;
    }
  }
}
// Corpus 1's original empty seed rows are recognizable by their generated 101..410
// placeholders. Reuse those IDs only when they are still blank, unmapped, and unlinked.
// User-created rows are never reassigned by this migration.
const building1 = one("SELECT id FROM buildings WHERE name='Корпус 1'");
for (const [floorNumberText, plan] of Object.entries(corpus1FloorPlans)) {
  const floorNumber = Number(floorNumberText);
  const floorRow = one(
    "SELECT id FROM floors WHERE building_id=? AND number=?",
    [building1.id, floorNumber],
  );
  if (!floorRow) continue;
  const rows = all("SELECT * FROM rooms WHERE floor_id=? ORDER BY id", [
    floorRow.id,
  ]);
  for (const spec of plan.rooms) {
    if (rows.some((r: any) => r.map_key === spec.key)) continue;
    const placeholderNumber = String(floorNumber * 100 + spec.number);
    const placeholder = rows.find(
      (r: any) =>
        String(r.number) === placeholderNumber &&
        !r.map_key &&
        !String(r.name || "").trim() &&
        !one("SELECT id FROM printers WHERE room_id=?", [r.id]),
    );
    if (placeholder) {
      db.run("UPDATE rooms SET number=?,name=?,map_key=? WHERE id=?", [
        String(spec.number),
        spec.name,
        spec.key,
        placeholder.id,
      ]);
      Object.assign(placeholder, {
        number: String(spec.number),
        name: spec.name,
        map_key: spec.key,
      });
      mapChanged = true;
      continue;
    }
    const sameNumber = rows.find(
      (r: any) => String(r.number) === String(spec.number),
    );
    if (sameNumber) {
      // Only a label match can safely complete an interrupted prior mapping.
      if (
        !sameNumber.map_key &&
        String(sameNumber.name || "").trim() === spec.name
      ) {
        db.run("UPDATE rooms SET map_key=? WHERE id=?", [
          spec.key,
          sameNumber.id,
        ]);
        sameNumber.map_key = spec.key;
        mapChanged = true;
      }
      continue;
    }
    db.run("INSERT INTO rooms(floor_id,number,name,map_key) VALUES (?,?,?,?)", [
      floorRow.id,
      String(spec.number),
      spec.name,
      spec.key,
    ]);
    rows.push(one("SELECT * FROM rooms WHERE id=last_insert_rowid()"));
    mapChanged = true;
  }
}
if (mapChanged) persist();

// Additive migration: Corpus 2 workshops (floors 1 and 2).
// Rooms use a storage-only prefix because the legacy schema has
// UNIQUE(floor_id, number) and both building sections share a floor row.
// The map always displays the original room number from the plan geometry.
if (
  !one(
    "SELECT version FROM schema_migrations WHERE version='corpus-2-workshops-1'",
  )
) {
  db.run("BEGIN");
  try {
    const workshopsSectionId = "workshops";
    const workshopsBuilding = one(
      "SELECT id FROM buildings WHERE name='Корпус 2'",
    );
    if (!workshopsBuilding) throw Error("Не найден корпус №2 для мастерских.");

    db.run(
      "INSERT OR IGNORE INTO building_sections(id,building_id,name) VALUES (?,?,?)",
      [workshopsSectionId, workshopsBuilding.id, "Мастерские"],
    );

    const workshopPlans = [workshopsFloor1Plan, workshopsFloor2Plan];
    for (const plan of workshopPlans) {
      const floorRow = one(
        "SELECT id FROM floors WHERE building_id=? AND number=?",
        [workshopsBuilding.id, plan.floor],
      );
      if (!floorRow) {
        db.run("INSERT INTO floors(building_id,number) VALUES (?,?)", [
          workshopsBuilding.id,
          plan.floor,
        ]);
      }
      const resolvedFloor = one(
        "SELECT id FROM floors WHERE building_id=? AND number=?",
        [workshopsBuilding.id, plan.floor],
      );
      if (!resolvedFloor)
        throw Error(`Не удалось создать ${plan.floor} этаж мастерских.`);

      db.run(
        "INSERT OR IGNORE INTO floor_plans(id,section_id,floor_number,title) VALUES (?,?,?,?)",
        [
          `workshops-f${plan.floor}`,
          workshopsSectionId,
          plan.floor,
          `${plan.floor} этаж · Мастерские`,
        ],
      );

      const occurrences = new Map<number, number>();
      const totals = new Map<number, number>();
      for (const spec of plan.rooms) {
        totals.set(spec.number, (totals.get(spec.number) || 0) + 1);
      }

      for (const spec of plan.rooms) {
        const existing = one("SELECT id FROM rooms WHERE map_key=?", [
          spec.key,
        ]);
        if (existing) {
          db.run("UPDATE rooms SET section_id='workshops' WHERE id=?", [
            existing.id,
          ]);
          continue;
        }

        const occurrence = (occurrences.get(spec.number) || 0) + 1;
        occurrences.set(spec.number, occurrence);
        const duplicateSuffix =
          (totals.get(spec.number) || 0) > 1 ? `-${occurrence}` : "";
        const storedNumber = `Мастерские-${spec.number}${duplicateSuffix}`;
        const placementAllowed = isPrinterPlacementForbidden(spec.name) ? 0 : 1;

        db.run(
          "INSERT INTO rooms(floor_id,number,name,map_key,section_id,printer_placement_allowed) VALUES (?,?,?,?,?,?)",
          [
            resolvedFloor.id,
            storedNumber,
            spec.name,
            spec.key,
            workshopsSectionId,
            placementAllowed,
          ],
        );
      }
    }

    db.run(
      "INSERT INTO schema_migrations(version) VALUES ('corpus-2-workshops-1')",
    );
    db.run("COMMIT");
    persist();
  } catch (e) {
    db.run("ROLLBACK");
    throw e;
  }
}

// Corpus 2 workshops, floor 1: the following rooms remain visible on the plan,
// but cannot be used for printer placement. Update only the placement flag;
// room IDs, map keys, numbers, printer links and history remain unchanged.
if (
  !one(
    "SELECT version FROM schema_migrations WHERE version='corpus2-workshops-floor1-placement-1'",
  )
) {
  db.run("BEGIN");
  try {
    const unavailableMapKeys = [
      "workshops-b2-f1-03", // Теплопункт
      "workshops-b2-f1-04", // Инструментальный склад
      "workshops-b2-f1-05", // Тренажёрный класс
      "workshops-b2-f1-06", // Мужской туалет
      "workshops-b2-f1-07", // Служебный туалет
      "workshops-b2-f1-08", // Слесарная мастерская
      "workshops-b2-f1-09", // Слесарная мастерская
      "workshops-b2-f1-10", // Основной выход
      "workshops-b2-f1-13", // Запасный выход
      "workshops-b2-f1-14", // Эл. узел
    ];

    for (const mapKey of unavailableMapKeys) {
      const target = one("SELECT id FROM rooms WHERE map_key=?", [mapKey]);
      if (!target) {
        throw Error(
          `Не найдено помещение мастерских ${mapKey}; миграция доступности не применена.`,
        );
      }
      db.run("UPDATE rooms SET printer_placement_allowed=0 WHERE id=?", [
        target.id,
      ]);
    }

    db.run(
      "INSERT INTO schema_migrations(version) VALUES ('corpus2-workshops-floor1-placement-1')",
    );
    db.run("COMMIT");
    persist();
  } catch (error) {
    db.run("ROLLBACK");
    throw error;
  }
}

const mappedRoomNames = new Map<string, string>(
  [
    ...Object.values(floorPlans),
    ...Object.values(corpus1FloorPlans),
    ...Object.values(upmFloorPlans),
    workshopsFloor1Plan,
    workshopsFloor2Plan,
  ].flatMap((plan) =>
    plan.rooms.map((room) => [room.key, room.name] as [string, string]),
  ),
);
if (
  !one(
    "SELECT version FROM schema_migrations WHERE version='printer-placement-map-names-1'",
  )
) {
  for (const room of all("SELECT id,name,map_key FROM rooms")) {
    const mappedName = mappedRoomNames.get(String(room.map_key || ""));
    if (
      isPrinterPlacementForbidden(room.name) ||
      (mappedName && isPrinterPlacementForbidden(mappedName))
    ) {
      db.run("UPDATE rooms SET printer_placement_allowed=0 WHERE id=?", [
        room.id,
      ]);
    }
  }
  db.run(
    "INSERT INTO schema_migrations(version) VALUES ('printer-placement-map-names-1')",
  );
  persist();
}

// Corpus 1, main section, floor 1: the assembly hall and archive remain
// visible on the floor plan, but cannot be selected as printer locations.
// This migration changes only the placement flag and preserves room IDs,
// geometry keys, existing printer links, and history.
if (
  !one(
    "SELECT version FROM schema_migrations WHERE version='corpus1-floor1-room-placement-1'",
  )
) {
  db.run("BEGIN");
  try {
    for (const mapKey of ["room-b1-f1-12", "room-b1-f1-14"]) {
      const target = one("SELECT id FROM rooms WHERE map_key=?", [mapKey]);
      if (!target) {
        throw Error(
          `Не найдено помещение ${mapKey} для настройки доступности установки принтера.`,
        );
      }
      db.run("UPDATE rooms SET printer_placement_allowed=0 WHERE id=?", [
        target.id,
      ]);
    }
    db.run(
      "INSERT INTO schema_migrations(version) VALUES ('corpus1-floor1-room-placement-1')",
    );
    db.run("COMMIT");
    persist();
  } catch (error) {
    db.run("ROLLBACK");
    throw error;
  }
}

// Corpus 1 UPM, floor 1: storage rooms, classroom, mechanical workshop,
// stone-working workshop, and locksmith workshop are visible but unavailable
// for printer placement. Room IDs, map keys, existing printer links and history
// are preserved. The migration is applied once per database.
if (
  !one(
    "SELECT version FROM schema_migrations WHERE version='corpus1-upm-floor1-placement-1'",
  )
) {
  db.run("BEGIN");
  try {
    const unavailableMapKeys = [
      "upm-f1-1",
      "upm-f1-2",
      "upm-f1-3",
      "upm-f1-4",
      "upm-f1-5",
      "upm-f1-6",
      "upm-f1-10",
      "upm-f1-11",
      "upm-f1-13",
      "upm-f1-17",
    ];

    for (const mapKey of unavailableMapKeys) {
      const target = one("SELECT id FROM rooms WHERE map_key=?", [mapKey]);
      if (!target) {
        throw Error(
          `Не найдено помещение УПМ ${mapKey}; миграция доступности не применена.`,
        );
      }
      db.run("UPDATE rooms SET printer_placement_allowed=0 WHERE id=?", [
        target.id,
      ]);
    }

    db.run(
      "INSERT INTO schema_migrations(version) VALUES ('corpus1-upm-floor1-placement-1')",
    );
    db.run("COMMIT");
    persist();
  } catch (error) {
    db.run("ROLLBACK");
    throw error;
  }
}

const message = (e: any) => {
  const s = String(e?.message || "");
  if (s.includes("printers.inventory"))
    return "Инвентарный номер уже используется. Укажите другой номер.";
  if (s.includes("printer_models.brand, printer_models.model"))
    return "Такая модель уже есть в справочнике. Выберите её из списка.";
  if (s.includes("FOREIGN KEY constraint failed"))
    return "Выбранная модель, комната или картридж больше не доступны. Обновите список и повторите.";
  return s || "Не удалось выполнить операцию";
};
const fail = (res: any, e: any) => res.status(400).json({ error: message(e) });
const printerSelect =
  "SELECT p.*,m.brand,m.model model_name,r.number room_number,r.map_key room_map_key,f.number floor_number,f.building_id,COALESCE(NULLIF(c.name,''),c.model) cartridge_name,c.article_number cartridge_article_number FROM printers p LEFT JOIN printer_models m ON m.id=p.model_id LEFT JOIN rooms r ON r.id=p.room_id LEFT JOIN floors f ON f.id=r.floor_id LEFT JOIN cartridges c ON c.id=p.cartridge_id";
const cartridgeSelect = `SELECT c.*,COALESCE(NULLIF(c.name,''),c.model) display_name,COALESCE(NULLIF(c.manufacturer,''),c.brand) display_manufacturer FROM cartridges c`;
app.get("/api/catalog/models", (q, res) => {
  const term = normalized(q.query.q);
  const rows = all(
    `SELECT m.*,(SELECT COUNT(*) FROM printers p WHERE p.model_id=m.id) printer_count,(SELECT COUNT(*) FROM compatibility x WHERE x.printer_model_id=m.id) cartridge_count FROM printer_models m ORDER BY m.brand,m.model`,
  );
  res.json(
    rows.filter(
      (m) =>
        !term ||
        [m.brand, m.model, m.aliases, m.notes].some((v) =>
          normalized(v).includes(term),
        ),
    ),
  );
});
app.get("/api/catalog/search-local", (q, res) => {
  const term = normalized(q.query.q);
  if (!term) return res.json({ models: [], cartridges: [], compatibility: [] });
  const models = all("SELECT * FROM printer_models ORDER BY brand,model")
    .filter((m) =>
      [m.brand, m.model, m.aliases, m.notes].some((v) =>
        normalized(v).includes(term),
      ),
    )
    .map((m) => ({ ...m, matchType: "model" }));
  const cartridges = all("SELECT * FROM cartridges ORDER BY manufacturer,name")
    .filter((c) =>
      [c.manufacturer, c.name, c.model, c.article_number].some((v) =>
        normalized(v).includes(term),
      ),
    )
    .map((c) => ({ ...c, matchType: "cartridge" }));
  const linked = all(
    "SELECT x.*,c.name cartridge_name,c.article_number,m.brand,m.model FROM compatibility x JOIN cartridges c ON c.id=x.cartridge_id JOIN printer_models m ON m.id=x.printer_model_id",
  ).filter((x) =>
    normalized(
      [x.cartridge_name, x.article_number, x.brand, x.model].join(" "),
    ).includes(term),
  );
  return res.json({ models, cartridges, compatibility: linked });
});
app.get("/api/catalog/cartridges", (q, res) => {
  const term = normalized(q.query.q);
  const rows = all(
    `${cartridgeSelect} ORDER BY display_manufacturer,display_name`,
  );
  res.json(
    rows.filter(
      (c) =>
        !term ||
        [c.name, c.model, c.article_number, c.manufacturer, c.brand].some((v) =>
          normalized(v).includes(term),
        ),
    ),
  );
});
app.get("/api/catalog/manufacturers", (_q, res) =>
  res.json(all("SELECT * FROM manufacturers ORDER BY name")),
);
app.get("/api/catalog/history", (q, res) =>
  res.json(all("SELECT * FROM catalog_history ORDER BY id DESC LIMIT 200")),
);
app.get("/api/catalog/export", (q, res) =>
  res.json({
    exportedAt: new Date().toISOString(),
    manufacturers: all("SELECT * FROM manufacturers ORDER BY name"),
    models: all("SELECT * FROM printer_models ORDER BY brand,model"),
    cartridges: all("SELECT * FROM cartridges ORDER BY manufacturer,name"),
    compatibility: all(
      "SELECT * FROM compatibility ORDER BY cartridge_id,printer_model_id",
    ),
  }),
);
app.get("/api/catalog/backup", (_q, res) => {
  persist();
  res.download(dbPath, "printoffice-backup.sqlite");
});
app.get("/api/catalog/external-search", async (q, res) => {
  try {
    const term = String(q.query.q || "").trim(),
      manufacturer = String(q.query.manufacturer || "").trim();
    if (!term)
      return res
        .status(400)
        .json({ error: "Введите производителя или модель для поиска." });
    res.json(await searchExternalCatalog(term, manufacturer));
  } catch (e) {
    fail(res, e);
  }
});
app.post("/api/catalog/external-preview", (q, res) => {
  const d = q.body,
    brand = String(d.manufacturer || "").trim(),
    model = String(d.model || "").trim(),
    norm = normalized(brand + model);
  if (!brand || !model)
    return res
      .status(400)
      .json({ error: "Укажите производителя и название модели." });
  const match = all("SELECT id,brand,model,aliases FROM printer_models").find(
    (m) =>
      normalized(m.brand + m.model) === norm ||
      String(m.aliases || "")
        .split(/[\n;,]/)
        .some((a: string) => normalized(a) === normalized(model)),
  );
  res.json({
    duplicate: match || null,
    preview: {
      ...d,
      manufacturer: brand,
      model,
      receivedAt: new Date().toISOString(),
    },
    willOverwrite: false,
  });
});
app.post("/api/catalog/external-save", (q, res) => {
  try {
    const d = q.body,
      brand = String(d.manufacturer || "").trim(),
      model = String(d.model || "").trim();
    if (!brand || !model) throw Error("Укажите производителя и модель.");
    if (
      all("SELECT id,brand,model,aliases FROM printer_models").some(
        (m) =>
          normalized(m.brand + m.model) === normalized(brand + model) ||
          String(m.aliases || "")
            .split(/[\n;,]/)
            .some((a: string) => normalized(a) === normalized(model)),
      )
    )
      throw Error("Такая модель уже есть в локальном каталоге.");
    const sourceUrl = String(d.sourceUrl || "").trim();
    if (!/^https?:\/\//i.test(sourceUrl))
      throw Error(
        "Добавляйте модель только с проверяемой ссылкой на источник.",
      );
    db.run("BEGIN");
    db.run(
      "INSERT INTO printer_models(brand,model,aliases,technology,device_type,color_mode,print_format,notes,source_url,verified_at) VALUES (?,?,?,?,?,?,?,?,?,?)",
      [
        brand,
        model,
        Array.isArray(d.aliases)
          ? d.aliases.join("\n")
          : String(d.aliases || ""),
        String(d.technology || ""),
        String(d.deviceType || ""),
        String(d.colorMode || ""),
        String(d.printFormat || ""),
        String(d.notes || ""),
        sourceUrl,
        String(d.verifiedAt || new Date().toISOString()),
      ],
    );
    const id = one("SELECT last_insert_rowid() id").id;
    db.run("INSERT OR IGNORE INTO manufacturers(name) VALUES (?)", [brand]);
    for (const c of Array.isArray(d.confirmedCartridges)
      ? d.confirmedCartridges
      : []) {
      const name = String(c.name || "").trim();
      if (!name) continue;
      const manufacturer = String(c.manufacturer || brand).trim(),
        article = String(c.articleNumber || "").trim();
      let existing = article
        ? one("SELECT id FROM cartridges WHERE article_number=?", [article])
        : one(
            "SELECT id FROM cartridges WHERE lower(manufacturer)=lower(?) AND lower(name)=lower(?)",
            [manufacturer, name],
          );
      let cartridgeId = existing?.id;
      if (!cartridgeId) {
        db.run(
          "INSERT INTO cartridges(brand,model,color,name,article_number,manufacturer,cartridge_type,source_url,verified_at,compatibility_source) VALUES (?,?,?,?,?,?,?,?,?,?)",
          [
            manufacturer,
            name,
            String(c.color || ""),
            name,
            article,
            manufacturer,
            String(c.type || ""),
            String(c.sourceUrl || sourceUrl),
            String(d.verifiedAt || new Date().toISOString()),
            String(c.sourceUrl || sourceUrl),
          ],
        );
        cartridgeId = one("SELECT last_insert_rowid() id").id;
      }
      db.run(
        "INSERT OR IGNORE INTO compatibility(cartridge_id,printer_model_id,kind,compatibility_source) VALUES (?,?,'EXACT',?)",
        [cartridgeId, id, String(c.sourceUrl || sourceUrl)],
      );
    }
    db.run("COMMIT");
    persist();
    res.json({ id });
  } catch (e) {
    try {
      db.run("ROLLBACK");
    } catch {}
    fail(res, e);
  }
});
const importValid = (type: string, rows: any[]) => {
  const seen = new Set<string>(),
    errors: any[] = [],
    warnings: any[] = [];
  const valid = rows.map((r, i) => {
    const row = i + 2;
    if (type === "manufacturers") {
      const name = String(r.name || r.manufacturer || "").trim();
      if (!name) {
        errors.push({ row, message: "Не указано название производителя." });
        return null;
      }
      const key = normalized(name);
      if (
        seen.has(key) ||
        one("SELECT id FROM manufacturers WHERE lower(name)=lower(?)", [name])
      ) {
        warnings.push({
          row,
          message: "Производитель уже существует; строка будет пропущена.",
        });
        return null;
      }
      seen.add(key);
      return { name, sourceUrl: r.sourceUrl || "" };
    }
    if (type === "models") {
      const manufacturer = String(r.manufacturer || "").trim(),
        model = String(r.model || "").trim();
      if (!model) {
        errors.push({ row, message: "Не указана модель принтера." });
        return null;
      }
      const key = normalized(manufacturer + model);
      if (
        seen.has(key) ||
        all("SELECT brand,model FROM printer_models").some(
          (m) => normalized(m.brand + m.model) === key,
        )
      ) {
        warnings.push({
          row,
          message: "Модель уже существует; строка будет пропущена.",
        });
        return null;
      }
      seen.add(key);
      return { ...r, manufacturer, model };
    }
    if (type === "cartridges") {
      const name = String(r.name || r.model || "").trim(),
        manufacturer = String(r.manufacturer || "").trim(),
        articleNumber = String(
          r.articleNumber || r.article_number || "",
        ).trim();
      if (!name && !articleNumber) {
        errors.push({ row, message: "Нужно название или артикул картриджа." });
        return null;
      }
      if (
        articleNumber &&
        one("SELECT id FROM cartridges WHERE article_number=?", [articleNumber])
      ) {
        warnings.push({
          row,
          message: "Артикул уже существует; строка будет пропущена.",
        });
        return null;
      }
      if (r.sourceUrl && !/^https?:\/\//i.test(String(r.sourceUrl))) {
        errors.push({
          row,
          message: "Ссылка на источник должна использовать HTTP или HTTPS.",
        });
        return null;
      }
      if (
        r.type &&
        !["ORIGINAL", "COMPATIBLE", "Оригинальный", "Совместимый"].includes(
          String(r.type),
        )
      ) {
        errors.push({
          row,
          message: "Тип картриджа: ORIGINAL или COMPATIBLE.",
        });
        return null;
      }
      const key = normalized(manufacturer + name + articleNumber);
      if (
        seen.has(key) ||
        (articleNumber &&
          one("SELECT id FROM cartridges WHERE article_number=?", [
            articleNumber,
          ])) ||
        all("SELECT manufacturer,name,article_number FROM cartridges").some(
          (c) => normalized(c.manufacturer + c.name + c.article_number) === key,
        )
      ) {
        warnings.push({
          row,
          message: "Картридж уже существует; строка будет пропущена.",
        });
        return null;
      }
      seen.add(key);
      return { ...r, name: name || articleNumber, manufacturer, articleNumber };
    }
    if (type === "compatibility") {
      const cartridge = String(
          r.cartridgeArticle || r.articleNumber || "",
        ).trim(),
        manufacturer = String(
          r.printerManufacturer || r.manufacturer || "",
        ).trim(),
        model = String(r.printerModel || r.model || "").trim();
      const c = one(
          "SELECT id FROM cartridges WHERE article_number=? OR name=?",
          [cartridge, cartridge],
        ),
        m = all("SELECT id,brand,model FROM printer_models").find(
          (x) =>
            normalized(x.brand) === normalized(manufacturer) &&
            normalized(x.model) === normalized(model),
        );
      if (!c || !m) {
        errors.push({
          row,
          message: "Не найдена связанная модель или картридж по артикулу.",
        });
        return null;
      }
      const key = c.id + ":" + m.id;
      if (
        seen.has(key) ||
        one(
          "SELECT 1 FROM compatibility WHERE cartridge_id=? AND printer_model_id=?",
          [c.id, m.id],
        )
      ) {
        warnings.push({
          row,
          message: "Связь уже существует; строка будет пропущена.",
        });
        return null;
      }
      seen.add(key);
      return {
        ...r,
        cartridgeId: c.id,
        printerModelId: m.id,
        type: r.type === "ALTERNATIVE" ? "ALTERNATIVE" : "EXACT",
      };
    }
    errors.push({ row, message: "Неизвестный тип импорта." });
    return null;
  });
  return {
    type,
    valid: valid.filter(Boolean),
    errors,
    warnings,
    total: rows.length,
  };
};
app.post("/api/catalog/import-preview", (q, res) => {
  const type = String(q.body.type || ""),
    rows = Array.isArray(q.body.rows) ? q.body.rows : [];
  if (
    !["manufacturers", "models", "cartridges", "compatibility"].includes(type)
  )
    return res.status(400).json({ error: "Неизвестный тип каталога." });
  if (rows.length > 10000)
    return res
      .status(400)
      .json({ error: "За один импорт можно проверить не более 10 000 строк." });
  res.json(importValid(type, rows));
});
app.post("/api/catalog/import-commit", (q, res) => {
  try {
    const preview = importValid(
      String(q.body.type || ""),
      Array.isArray(q.body.rows) ? q.body.rows : [],
    );
    if (preview.errors.length)
      throw Error("Исправьте ошибки в строках перед импортом.");
    db.run("BEGIN");
    for (const r of preview.valid as any[]) {
      if (preview.type === "manufacturers")
        db.run(
          "INSERT OR IGNORE INTO manufacturers(name,source_url) VALUES (?,?)",
          [r.name, r.sourceUrl || ""],
        );
      if (preview.type === "models") {
        db.run("INSERT OR IGNORE INTO manufacturers(name) VALUES (?)", [
          r.manufacturer || "",
        ]);
        db.run(
          "INSERT OR IGNORE INTO printer_models(brand,model,aliases,technology,device_type,color_mode,print_format,source_url,verified_at) VALUES (?,?,?,?,?,?,?,?,?)",
          [
            r.manufacturer,
            r.model,
            Array.isArray(r.aliases)
              ? r.aliases.join("\n")
              : String(r.aliases || ""),
            r.technology || "",
            r.deviceType || "",
            r.colorMode || "",
            r.printFormat || "",
            r.sourceUrl || "",
            r.verifiedAt || "",
          ],
        );
      }
      if (preview.type === "cartridges") {
        if (r.manufacturer)
          db.run("INSERT OR IGNORE INTO manufacturers(name) VALUES (?)", [
            r.manufacturer,
          ]);
        db.run(
          "INSERT OR IGNORE INTO cartridges(brand,model,color,name,article_number,manufacturer,cartridge_type,yield_pages,source_url,verified_at,compatibility_source) VALUES (?,?,?,?,?,?,?,?,?,?,?)",
          [
            r.manufacturer || "",
            r.name || r.articleNumber,
            r.color || "",
            r.name || r.articleNumber,
            r.articleNumber || "",
            r.manufacturer || "",
            r.type || "",
            Number(r.yieldPages) || null,
            r.sourceUrl || "",
            r.verifiedAt || "",
            r.compatibilitySource || "",
          ],
        );
      }
      if (preview.type === "compatibility")
        db.run(
          "INSERT OR IGNORE INTO compatibility(cartridge_id,printer_model_id,kind,compatibility_source) VALUES (?,?,?,?)",
          [
            r.cartridgeId,
            r.printerModelId,
            r.type,
            r.compatibilitySource || r.sourceUrl || "",
          ],
        );
    }
    db.run("COMMIT");
    persist();
    res.json({ imported: preview.valid.length, warnings: preview.warnings });
  } catch (e) {
    try {
      db.run("ROLLBACK");
    } catch {}
    fail(res, e);
  }
});
app.get("/api/catalog/cartridges/:id", (q, res) => {
  const id = Number(q.params.id),
    c = one(`${cartridgeSelect} WHERE c.id=?`, [id]);
  if (!c) return res.status(404).json({ error: "Картридж не найден" });
  res.json({
    ...c,
    compatibility: all(
      `SELECT x.*,m.brand,m.model FROM compatibility x JOIN printer_models m ON m.id=x.printer_model_id WHERE x.cartridge_id=? ORDER BY x.kind,m.brand,m.model`,
      [id],
    ),
    printer_count: Number(
      one(
        "SELECT COUNT(*) n FROM printers p JOIN compatibility x ON x.printer_model_id=p.model_id WHERE x.cartridge_id=?",
        [id],
      )?.n || 0,
    ),
  });
});
app.post("/api/catalog/cartridges", (q, res) => {
  try {
    const d = q.body,
      name = String(d.name || "").trim(),
      manufacturer = String(d.manufacturer || "").trim(),
      article = String(d.articleNumber || "").trim();
    if (!name) throw Error("Укажите название картриджа.");
    db.run(
      "INSERT INTO cartridges(brand,model,color,name,article_number,manufacturer,notes,cartridge_type,yield_pages,source_url,verified_at,compatibility_source) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)",
      [
        manufacturer,
        name,
        d.color || "",
        name,
        article,
        manufacturer,
        String(d.notes || "").trim(),
        String(d.type || ""),
        Number(d.yieldPages) || null,
        String(d.sourceUrl || ""),
        String(d.verifiedAt || ""),
        String(d.compatibilitySource || ""),
      ],
    );
    if (manufacturer)
      db.run("INSERT OR IGNORE INTO manufacturers(name) VALUES (?)", [
        manufacturer,
      ]);
    persist();
    res.json({ id: one("SELECT last_insert_rowid() id").id });
  } catch (e) {
    fail(res, e);
  }
});
app.put("/api/catalog/cartridges/:id", (q, res) => {
  try {
    const d = q.body,
      name = String(d.name || "").trim(),
      manufacturer = String(d.manufacturer || "").trim();
    if (!name) throw Error("Укажите название картриджа.");
    db.run(
      "UPDATE cartridges SET brand=?,model=?,color=?,name=?,article_number=?,manufacturer=?,notes=?,cartridge_type=?,yield_pages=?,source_url=?,verified_at=?,compatibility_source=?,updated_at=CURRENT_TIMESTAMP WHERE id=?",
      [
        manufacturer,
        name,
        d.color || "",
        name,
        String(d.articleNumber || "").trim(),
        manufacturer,
        String(d.notes || "").trim(),
        String(d.type || ""),
        Number(d.yieldPages) || null,
        String(d.sourceUrl || ""),
        String(d.verifiedAt || ""),
        String(d.compatibilitySource || ""),
        q.params.id,
      ],
    );
    persist();
    res.json({ ok: true });
  } catch (e) {
    fail(res, e);
  }
});
app.delete("/api/catalog/cartridges/:id", (q, res) => {
  try {
    const id = Number(q.params.id);
    if (one("SELECT 1 FROM compatibility WHERE cartridge_id=?", [id]))
      throw Error("Сначала удалите связи совместимости.");
    if (one("SELECT 1 FROM printers WHERE cartridge_id=?", [id]))
      throw Error(
        "Картридж установлен в физических принтерах. Сначала измените их данные.",
      );
    db.run("DELETE FROM cartridges WHERE id=?", [id]);
    persist();
    res.json({ ok: true });
  } catch (e) {
    fail(res, e);
  }
});
app.delete("/api/catalog/models/:id", (q, res) => {
  try {
    const id = Number(q.params.id);
    if (one("SELECT 1 FROM printers WHERE model_id=?", [id]))
      throw Error(
        "Модель используется физическими принтерами. Переназначьте или удалите устройства.",
      );
    if (one("SELECT 1 FROM compatibility WHERE printer_model_id=?", [id]))
      throw Error("Сначала удалите связи совместимости этой модели.");
    db.run("DELETE FROM printer_models WHERE id=?", [id]);
    persist();
    res.json({ ok: true });
  } catch (e) {
    fail(res, e);
  }
});
app.post("/api/catalog/compatibility", (q, res) => {
  try {
    const d = q.body,
      kind = d.type === "ALTERNATIVE" ? "ALTERNATIVE" : "EXACT";
    if (
      one(
        "SELECT 1 FROM compatibility WHERE cartridge_id=? AND printer_model_id=?",
        [d.cartridgeId, d.printerModelId],
      )
    )
      throw Error("Эта модель уже добавлена в совместимость.");
    db.run(
      "INSERT INTO compatibility(cartridge_id,printer_model_id,kind,notes,compatibility_source) VALUES (?,?,?,?,?)",
      [
        d.cartridgeId,
        d.printerModelId,
        kind,
        String(d.notes || "").trim(),
        String(d.compatibilitySource || "").trim(),
      ],
    );
    persist();
    res.json({ ok: true });
  } catch (e) {
    fail(res, e);
  }
});
app.delete("/api/catalog/compatibility/:cartridgeId/:modelId", (q, res) => {
  try {
    db.run(
      "DELETE FROM compatibility WHERE cartridge_id=? AND printer_model_id=?",
      [q.params.cartridgeId, q.params.modelId],
    );
    persist();
    res.json({ ok: true });
  } catch (e) {
    fail(res, e);
  }
});
app.get("/api/catalog/search/:cartridgeId", (q, res) => {
  const id = Number(q.params.cartridgeId),
    mode = q.query.mode === "installed" ? "installed" : "compatible";
  const rows = all(
    `SELECT p.id printer_id,p.inventory inventory_number,p.serial_number,p.room_id,m.id printer_model_id,m.brand manufacturer,m.model model_name,${mode === "installed" ? "'INSTALLED'" : "x.kind"} compatibility_type,COALESCE(NULLIF(c.name,''),c.model) cartridge_name,COALESCE(NULLIF(ic.name,''),ic.model) installed_cartridge_name,r.number room_number,r.map_key room_map_key,r.name room_name,f.id floor_id,f.number floor_number,b.id building_id,b.name building_name FROM printers p JOIN printer_models m ON m.id=p.model_id LEFT JOIN compatibility x ON x.printer_model_id=m.id AND x.cartridge_id=? LEFT JOIN cartridges c ON c.id=x.cartridge_id LEFT JOIN cartridges ic ON ic.id=p.cartridge_id LEFT JOIN rooms r ON r.id=p.room_id LEFT JOIN floors f ON f.id=r.floor_id LEFT JOIN buildings b ON b.id=f.building_id WHERE ${mode === "installed" ? "p.cartridge_id=?" : "x.cartridge_id IS NOT NULL"} ORDER BY x.kind,b.name,f.number,CAST(r.number AS INTEGER),p.inventory`,
    mode === "installed" ? [id, id] : [id],
  );
  const models =
    mode === "compatible"
      ? all(
          "SELECT m.id,m.brand,m.model,x.kind FROM compatibility x JOIN printer_models m ON m.id=x.printer_model_id WHERE x.cartridge_id=?",
          [id],
        )
      : [];
  res.json({
    cartridgeId: id,
    mode,
    models,
    printers: rows,
    exact: rows.filter((r) => r.compatibility_type === "EXACT"),
    alternative: rows.filter((r) => r.compatibility_type === "ALTERNATIVE"),
    byBuilding: all(
      `SELECT b.id,COALESCE(b.name,'Местоположение не указано') name,COUNT(DISTINCT p.id) printer_count,COUNT(DISTINCT r.id) room_count FROM printers p LEFT JOIN rooms r ON r.id=p.room_id LEFT JOIN floors f ON f.id=r.floor_id LEFT JOIN buildings b ON b.id=f.building_id ${mode === "installed" ? "WHERE p.cartridge_id=?" : "JOIN compatibility x ON x.printer_model_id=p.model_id AND x.cartridge_id=?"} GROUP BY b.id`,
      [id],
    ),
    byFloor: all(
      `SELECT b.id building_id,COALESCE(b.name,'Местоположение не указано') building_name,f.id floor_id,f.number floor_number,COUNT(DISTINCT p.id) printer_count,COUNT(DISTINCT r.id) room_count FROM printers p LEFT JOIN rooms r ON r.id=p.room_id LEFT JOIN floors f ON f.id=r.floor_id LEFT JOIN buildings b ON b.id=f.building_id ${mode === "installed" ? "WHERE p.cartridge_id=?" : "JOIN compatibility x ON x.printer_model_id=p.model_id AND x.cartridge_id=?"} GROUP BY b.id,f.id`,
      [id],
    ),
  });
});
app.get("/api/bootstrap", (_q, res) =>
  res.json({
    buildings: all("SELECT * FROM buildings"),
    floors: all("SELECT * FROM floors"),
    sections: all("SELECT * FROM building_sections"),
    plans: all("SELECT * FROM floor_plans"),
    transitions: all("SELECT * FROM plan_transitions"),
    rooms: all(
      "SELECT r.*,f.number floor_number,f.building_id,COALESCE(t.target_plan_id,'') transition_plan_id,COALESCE(t.target_room_id,0) transition_room_id FROM rooms r JOIN floors f ON f.id=r.floor_id LEFT JOIN plan_transitions t ON t.source_room_id=r.id",
    ),
    models: all("SELECT * FROM printer_models"),
    cartridges: all("SELECT * FROM cartridges"),
    compatibility: all("SELECT * FROM compatibility"),
    printers: all(printerSelect),
    printerHistory: all("SELECT * FROM printer_history ORDER BY id DESC"),
  }),
);
app.post("/api/models", (q, res) => {
  try {
    const brand = String(q.body.brand || "").trim(),
      model = String(q.body.model || "").trim();
    if (!model) throw Error("Укажите модель принтера.");
    if (
      all("SELECT id,brand,model,aliases FROM printer_models").some(
        (m) =>
          normalized(m.brand + m.model) === normalized(brand + model) ||
          String(m.aliases || "")
            .split(/[\n;,]/)
            .some((a: string) => normalized(a) === normalized(model)),
      )
    )
      throw Error("Такая модель уже есть в справочнике.");
    db.run(
      "INSERT INTO printer_models(brand,model,technology,notes,aliases,device_type,color_mode,print_format,source_url,verified_at) VALUES (?,?,?,?,?,?,?,?,?,?)",
      [
        brand,
        model,
        q.body.technology || "",
        String(q.body.notes || ""),
        Array.isArray(q.body.aliases)
          ? q.body.aliases.join("\n")
          : String(q.body.aliases || ""),
        String(q.body.deviceType || ""),
        String(q.body.colorMode || ""),
        String(q.body.printFormat || ""),
        String(q.body.sourceUrl || ""),
        String(q.body.verifiedAt || ""),
      ],
    );
    if (brand)
      db.run("INSERT OR IGNORE INTO manufacturers(name) VALUES (?)", [brand]);
    persist();
    res.json({ id: one("SELECT last_insert_rowid() id").id });
  } catch (e) {
    fail(res, e);
  }
});
app.put("/api/models/:id", (q, res) => {
  try {
    const brand = String(q.body.brand || "").trim(),
      model = String(q.body.model || "").trim();
    if (!model) throw Error("Укажите модель принтера.");
    if (
      all("SELECT id,brand,model,aliases FROM printer_models").some(
        (m) =>
          m.id !== Number(q.params.id) &&
          (normalized(m.brand + m.model) === normalized(brand + model) ||
            String(m.aliases || "")
              .split(/[\n;,]/)
              .some((a: string) => normalized(a) === normalized(model))),
      )
    )
      throw Error("Такая модель уже есть в справочнике.");
    db.run(
      "UPDATE printer_models SET brand=?,model=?,technology=?,notes=?,aliases=?,device_type=?,color_mode=?,print_format=?,source_url=?,verified_at=?,updated_at=CURRENT_TIMESTAMP WHERE id=?",
      [
        brand,
        model,
        q.body.technology || "",
        String(q.body.notes || ""),
        Array.isArray(q.body.aliases)
          ? q.body.aliases.join("\n")
          : String(q.body.aliases || ""),
        String(q.body.deviceType || ""),
        String(q.body.colorMode || ""),
        String(q.body.printFormat || ""),
        String(q.body.sourceUrl || ""),
        String(q.body.verifiedAt || ""),
        q.params.id,
      ],
    );
    if (brand)
      db.run("INSERT OR IGNORE INTO manufacturers(name) VALUES (?)", [brand]);
    persist();
    res.json({ ok: true });
  } catch (e) {
    fail(res, e);
  }
});
app.delete("/api/models/:id", (q, res) => {
  try {
    db.run("DELETE FROM printer_models WHERE id=?", [q.params.id]);
    persist();
    res.json({ ok: true });
  } catch (e) {
    fail(res, e);
  }
});
app.post("/api/cartridges", (q, res) => {
  try {
    const d = q.body;
    db.run("INSERT INTO cartridges(brand,model,color) VALUES (?,?,?)", [
      String(d.brand || "").trim(),
      String(d.model || "").trim(),
      d.color || "",
    ]);
    const id = one("SELECT last_insert_rowid() id").id;
    for (const c of d.compatibility || [])
      db.run(
        "INSERT INTO compatibility(cartridge_id,printer_model_id,kind) VALUES (?,?,?)",
        [
          id,
          c.modelId,
          c.kind === "ALTERNATIVE" || c.kind === "Альтернатива"
            ? "ALTERNATIVE"
            : "EXACT",
        ],
      );
    persist();
    res.json({ id });
  } catch (e) {
    fail(res, e);
  }
});
app.put("/api/cartridges/:id", (q, res) => {
  try {
    const d = q.body;
    db.run("UPDATE cartridges SET brand=?,model=?,color=? WHERE id=?", [
      String(d.brand || "").trim(),
      String(d.model || "").trim(),
      d.color || "",
      q.params.id,
    ]);
    db.run("DELETE FROM compatibility WHERE cartridge_id=?", [q.params.id]);
    for (const c of d.compatibility || [])
      db.run(
        "INSERT INTO compatibility(cartridge_id,printer_model_id,kind) VALUES (?,?,?)",
        [
          q.params.id,
          c.modelId,
          c.kind === "ALTERNATIVE" || c.kind === "Альтернатива"
            ? "ALTERNATIVE"
            : "EXACT",
        ],
      );
    persist();
    res.json({ ok: true });
  } catch (e) {
    fail(res, e);
  }
});
app.post("/api/printers", (q, res) => {
  try {
    const d = q.body,
      inventory = String(d.inventory || "").trim();
    if (
      d.roomId &&
      Number(
        one("SELECT printer_placement_allowed FROM rooms WHERE id=?", [
          d.roomId,
        ])?.printer_placement_allowed,
      ) === 0
    )
      throw Error("Установка принтера в этом помещении запрещена.");
    if (!inventory) throw Error("Укажите инвентарный номер.");
    if (!d.modelId) throw Error("Выберите модель принтера.");
    if (
      d.cartridgeId &&
      !one(
        "SELECT 1 FROM compatibility WHERE cartridge_id=? AND printer_model_id=?",
        [d.cartridgeId, d.modelId],
      )
    )
      throw Error(
        "Этот картридж не отмечен как совместимый с выбранной моделью.",
      );
    if (
      d.roomId !== null &&
      d.roomId !== undefined &&
      !one("SELECT id FROM rooms WHERE id=?", [d.roomId])
    )
      throw Error("Выбранное помещение не найдено.");
    db.run(
      "INSERT INTO printers(inventory,serial_number,model_id,room_id,status,cartridge_id,responsible,last_refill_date,last_cartridge_change_date,note) VALUES (?,?,?,?,?,?,?,?,?,?)",
      [
        inventory,
        String(d.serialNumber || "").trim(),
        Number(d.modelId),
        d.roomId || null,
        d.status || "Работает",
        d.cartridgeId || null,
        String(d.responsible || "").trim(),
        d.lastRefillDate || "",
        d.lastCartridgeChangeDate || "",
        String(d.note || "").trim(),
      ],
    );
    const id = one("SELECT last_insert_rowid() id").id;
    db.run(
      "INSERT INTO printer_history(printer_id,event_type,details) VALUES (?,?,?)",
      [id, "created", "Принтер добавлен"],
    );
    persist();
    res.json({ id, roomId: d.roomId || null });
  } catch (e) {
    fail(res, e);
  }
});
app.put("/api/printers/:id", (q, res) => {
  try {
    const d = q.body,
      id = Number(q.params.id),
      old = one("SELECT * FROM printers WHERE id=?", [id]),
      inventory = String(d.inventory || "").trim();
    if (!old) throw Error("Принтер не найден.");
    if (!inventory) throw Error("Укажите инвентарный номер.");
    if (!d.modelId) throw Error("Выберите модель принтера.");
    if (
      d.roomId &&
      Number(d.roomId) !== Number(old.room_id) &&
      Number(
        one("SELECT printer_placement_allowed FROM rooms WHERE id=?", [
          d.roomId,
        ])?.printer_placement_allowed,
      ) === 0
    )
      throw Error("Установка принтера в этом помещении запрещена.");
    if (
      d.cartridgeId &&
      (Number(d.cartridgeId) !== Number(old.cartridge_id || 0) ||
        Number(d.modelId) !== Number(old.model_id || 0)) &&
      !one(
        "SELECT 1 FROM compatibility WHERE cartridge_id=? AND printer_model_id=?",
        [d.cartridgeId, d.modelId],
      )
    )
      throw Error(
        "Этот картридж не отмечен как совместимый с выбранной моделью. Сначала выберите подтверждённый расходник.",
      );
    db.run(
      "UPDATE printers SET inventory=?,serial_number=?,model_id=?,room_id=?,status=?,cartridge_id=?,responsible=?,last_refill_date=?,last_cartridge_change_date=?,note=? WHERE id=?",
      [
        inventory,
        String(d.serialNumber || "").trim(),
        Number(d.modelId),
        d.roomId || null,
        d.status || "Работает",
        d.cartridgeId || null,
        String(d.responsible || "").trim(),
        d.lastRefillDate || "",
        d.lastCartridgeChangeDate || "",
        String(d.note || "").trim(),
        id,
      ],
    );
    if (old.room_id !== (d.roomId || null))
      db.run(
        "INSERT INTO printer_history(printer_id,event_type,details) VALUES (?,?,?)",
        [
          id,
          d.roomId ? "moved" : "unassigned",
          d.roomId
            ? `Перемещён в помещение ${d.roomLabel || d.roomId}`
            : "Принтер отвязан от помещения",
        ],
      );
    if (old.last_refill_date !== (d.lastRefillDate || ""))
      db.run(
        "INSERT INTO printer_history(printer_id,event_type,details) VALUES (?,?,?)",
        [id, "service", "Дата последней заправки обновлена"],
      );
    if (old.last_cartridge_change_date !== (d.lastCartridgeChangeDate || ""))
      db.run(
        "INSERT INTO printer_history(printer_id,event_type,details) VALUES (?,?,?)",
        [id, "service", "Дата замены картриджа обновлена"],
      );
    persist();
    res.json({ ok: true, id, roomId: d.roomId || null });
  } catch (e) {
    fail(res, e);
  }
});
app.patch("/api/printers/:id/location", (q, res) => {
  try {
    const id = Number(q.params.id),
      old = one("SELECT * FROM printers WHERE id=?", [id]),
      roomId = q.body.roomId || null;
    if (!old) throw Error("Принтер не найден.");
    if (roomId && !one("SELECT id FROM rooms WHERE id=?", [roomId]))
      throw Error("Выбранное помещение не найдено.");
    if (
      roomId &&
      Number(roomId) !== Number(old.room_id) &&
      Number(
        one("SELECT printer_placement_allowed FROM rooms WHERE id=?", [roomId])
          ?.printer_placement_allowed,
      ) === 0
    )
      throw Error("Установка принтера в этом помещении запрещена.");
    db.run("UPDATE printers SET room_id=? WHERE id=?", [roomId, id]);
    if (old.room_id !== roomId)
      db.run(
        "INSERT INTO printer_history(printer_id,event_type,details) VALUES (?,?,?)",
        [
          id,
          roomId ? "moved" : "unassigned",
          roomId
            ? `Перемещён в помещение ${q.body.roomLabel || roomId}`
            : "Принтер отвязан от помещения",
        ],
      );
    persist();
    res.json({ ok: true });
  } catch (e) {
    fail(res, e);
  }
});
app.delete("/api/printers/:id", (q, res) => {
  try {
    db.run("DELETE FROM printers WHERE id=?", [q.params.id]);
    persist();
    res.json({ ok: true });
  } catch (e) {
    fail(res, e);
  }
});
app.get("/api/printers/:id/history", (q, res) =>
  res.json(
    all("SELECT * FROM printer_history WHERE printer_id=? ORDER BY id DESC", [
      q.params.id,
    ]),
  ),
);
app.delete("/api/printers/:id", (q, res) => {
  try {
    db.run("DELETE FROM printers WHERE id=?", [q.params.id]);
    persist();
    res.json({ ok: true });
  } catch (e) {
    fail(res, e);
  }
});
app.patch("/api/rooms/:id/placement", (q, res) => {
  try {
    const allowed = q.body.printerPlacementAllowed ? 1 : 0;
    db.run("UPDATE rooms SET printer_placement_allowed=? WHERE id=?", [
      allowed,
      q.params.id,
    ]);
    persist();
    res.json({ ok: true, printerPlacementAllowed: !!allowed });
  } catch (e) {
    fail(res, e);
  }
});
app.patch("/api/rooms/:id", (q, res) => {
  try {
    const room = one("SELECT id FROM rooms WHERE id=?", [q.params.id]);
    if (!room) throw Error("Помещение не найдено.");
    const displayNumber = String(q.body.displayNumber ?? "").trim();
    if (!displayNumber) throw Error("Укажите отображаемый номер помещения.");
    db.run("UPDATE rooms SET name=?,display_number=? WHERE id=?", [
      String(q.body.name || "").trim(),
      displayNumber,
      q.params.id,
    ]);
    persist();
    res.json({ ok: true, displayNumber });
  } catch (e) {
    fail(res, e);
  }
});
app.post("/api/rooms/verify-edit-password", (q, res) => {
  if (!isPasswordValid(q.body?.password, editPassword))
    return res.status(401).json({ error: "Неверный пароль." });
  res.json({ ok: true });
});

app.post("/api/printers/verify-add-password", (q, res) => {
  if (!isPasswordValid(q.body?.password, editPassword))
    return res.status(401).json({ error: "Неверный пароль." });
  res.json({ ok: true });
});

app.post("/api/printers/verify-management-password", (q, res) => {
  if (!isPasswordValid(q.body?.password, managementPassword))
    return res.status(401).json({ error: "Неверный пароль." });
  res.json({ ok: true });
});

app.post("/api/map/verify-password", (q, res) => {
  const submitted = createHash("sha256")
    .update(String(q.body?.password || ""))
    .digest();
  const expected = Buffer.from(
    "344ab890b50675ee86ff44531e6876ac8898f2b022decb740f09c73d579c2661",
    "hex",
  );
  const valid =
    submitted.length === expected.length &&
    timingSafeEqual(submitted, expected);
  if (!valid) return res.status(401).json({ error: "Неверный пароль." });
  res.json({ ok: true });
});

const port = Number(process.env.PRINTOFFICE_PORT || 3001);
app.listen(port, "127.0.0.1", () =>
  console.log(`PrintOffice API: http://127.0.0.1:${port}`),
);
