
import initSqlJs from "sql.js";
import fs from "node:fs";
import path from "node:path";

const dbPath = path.resolve("data/printoffice.sqlite");
const outputPath = path.resolve("data/printoffice-export.json");

if (!fs.existsSync(dbPath)) {
  throw new Error(`SQLite database not found: ${dbPath}`);
}

const SQL = await initSqlJs();
const db = new SQL.Database(fs.readFileSync(dbPath));

const tables = [
  "buildings",
  "floors",
  "building_sections",
  "rooms",
  "floor_plans",
  "plan_transitions",
  "printer_models",
  "cartridges",
  "compatibility",
  "manufacturers",
  "printers",
  "printer_history",
  "catalog_history",
  "schema_migrations",
];

const exportData = {};

try {
  for (const table of tables) {
    const result = db.exec(`SELECT * FROM "${table}"`);

    if (result.length === 0) {
      exportData[table] = [];
      continue;
    }

    const columns = result[0].columns;

    exportData[table] = result[0].values.map((row) => {
      return Object.fromEntries(
        columns.map((column, index) => [column, row[index]]),
      );
    });

    console.log(`${table}: ${exportData[table].length}`);
  }

  fs.writeFileSync(
    outputPath,
    JSON.stringify(exportData),
    "utf8",
  );

  console.log("\nEXPORT SUCCESS");
  console.log("File:", outputPath);
  console.log(
    "Total records:",
    Object.values(exportData).reduce(
      (sum, rows) => sum + rows.length,
      0,
    ),
  );
} finally {
  db.close();
}
