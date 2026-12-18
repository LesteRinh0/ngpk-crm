
import initSqlJs from "sql.js";
import fs from "node:fs";

const SQL = await initSqlJs();
const db = new SQL.Database(
  fs.readFileSync("data/printoffice.sqlite"),
);

const result = db.exec(`
  SELECT name, tbl_name, sql
  FROM sqlite_master
  WHERE type = 'trigger'
  ORDER BY tbl_name, name
`);

for (const row of result[0]?.values || []) {
  console.log("\n========== " + row[0] + " ==========");
  console.log("TABLE:", row[1]);
  console.log(row[2]);
}

db.close();
