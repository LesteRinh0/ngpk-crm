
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

console.log("\n=== ТАБЛИЦЫ БАЗЫ ДАННЫХ ===\n");

for (const row of tables[0].values) {
  const name = row[0];
  const result = db.exec(`SELECT COUNT(*) FROM "${name}"`);

  console.log(`${name}: ${result[0].values[0][0]}`);
}

console.log("\n=== ПРОВЕРКА ЗАВЕРШЕНА ===");

db.close();
