
import initSqlJs from "sql.js";
import fs from "node:fs";

const SQL = await initSqlJs();
const db = new SQL.Database(
  fs.readFileSync("data/printoffice.sqlite")
);

console.log("\n=== INDEXES AND CONSTRAINTS ===");

const indexes = db.exec(`
  SELECT name, tbl_name, sql
  FROM sqlite_master
  WHERE type IN ('index', 'trigger')
    AND sql IS NOT NULL
  ORDER BY tbl_name, name
`);

if (indexes.length) {
  for (const row of indexes[0].values) {
    console.log("\n", row.join(" | "));
  }
}

console.log("\n=== FOREIGN KEY CHECK ===");

const fk = db.exec("PRAGMA foreign_key_check");

if (fk.length === 0) {
  console.log("No foreign key violations.");
} else {
  console.log("Violations:", fk[0].values.length);
  console.log(fk[0].values);
}

db.close();
