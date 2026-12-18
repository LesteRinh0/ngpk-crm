
import initSqlJs from "sql.js";
import fs from "node:fs";

const SQL = await initSqlJs();
const db = new SQL.Database(
  fs.readFileSync("data/printoffice.sqlite")
);

const tables = db.exec(`
  SELECT name
  FROM sqlite_master
  WHERE type = 'table'
    AND name NOT LIKE 'sqlite_%'
  ORDER BY name
`);

for (const row of tables[0].values) {
  const name = row[0];

  console.log(`\n========== ${name} ==========`);

  const schema = db.exec(`PRAGMA table_info("${name}")`);

  if (schema.length > 0) {
    for (const column of schema[0].values) {
      console.log(
        `${column[1]} | ${column[2]} | NOT NULL: ${column[3]} | DEFAULT: ${column[4]}`
      );
    }
  }

  const relations = db.exec(`PRAGMA foreign_key_list("${name}")`);

  if (relations.length > 0) {
    console.log("Связи:");

    for (const relation of relations[0].values) {
      console.log(`${relation[3]} -> ${relation[2]}.${relation[4]}`);
    }
  }
}

db.close();
console.log("\nПроверка завершена.");
