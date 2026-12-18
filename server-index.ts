import express from "express";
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
  "SELECT p.*,m.brand,m.model model_name,r.number room_number,f.number floor_number,f.building_id,c.model cartridge_name FROM printers p LEFT JOIN printer_models m ON m.id=p.model_id LEFT JOIN rooms r ON r.id=p.room_id LEFT JOIN floors f ON f.id=r.floor_id LEFT JOIN cartridges c ON c.id=p.cartridge_id";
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
    `SELECT p.id printer_id,p.inventory inventory_number,p.serial_number,p.room_id,m.id printer_model_id,m.brand manufacturer,m.model model_name,${mode === "installed" ? "'INSTALLED'" : "x.kind"} compatibility_type,COALESCE(NULLIF(c.name,''),c.model) cartridge_name,COALESCE(NULLIF(ic.name,''),ic.model) installed_cartridge_name,r.number room_number,r.name room_name,f.id floor_id,f.number floor_number,b.id building_id,b.name building_name FROM printers p JOIN printer_models m ON m.id=p.model_id LEFT JOIN compatibility x ON x.printer_model_id=m.id AND x.cartridge_id=? LEFT JOIN cartridges c ON c.id=x.cartridge_id LEFT JOIN cartridges ic ON ic.id=p.cartridge_id LEFT JOIN rooms r ON r.id=p.room_id LEFT JOIN floors f ON f.id=r.floor_id LEFT JOIN buildings b ON b.id=f.building_id WHERE ${mode === "installed" ? "p.cartridge_id=?" : "x.cartridge_id IS NOT NULL"} ORDER BY x.kind,b.name,f.number,CAST(r.number AS INTEGER),p.inventory`,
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
      !one(
        "SELECT 1 FROM compatibility WHERE cartridge_id=? AND printer_model_id=?",
        [d.cartridgeId, d.modelId],
      )
    )
      throw Error(
        "Этот картридж не отмечен как совместимый с выбранной моделью.",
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
    db.run("UPDATE rooms SET name=? WHERE id=?", [
      q.body.name || "",
      q.params.id,
    ]);
    persist();
    res.json({ ok: true });
  } catch (e) {
    fail(res, e);
  }
});
const port = Number(process.env.PRINTOFFICE_PORT || 3001);
app.listen(port, "127.0.0.1", () =>
  console.log(`PrintOffice API: http://127.0.0.1:${port}`),
);
