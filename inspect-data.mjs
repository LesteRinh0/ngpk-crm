
import initSqlJs from "sql.js";
import fs from "node:fs";

const SQL = await initSqlJs();
const db = new SQL.Database(
  fs.readFileSync("data/printoffice.sqlite")
);

const queries = [
  ["Здания", "SELECT * FROM buildings LIMIT 10"],
  ["Этажи", "SELECT * FROM floors LIMIT 10"],
  ["Помещения", "SELECT * FROM rooms LIMIT 10"],
  ["Принтеры", "SELECT * FROM printers LIMIT 10"],
  ["Модели", "SELECT * FROM printer_models LIMIT 10"],
  ["Картриджи", "SELECT * FROM cartridges LIMIT 10"],
  ["Совместимость", "SELECT * FROM compatibility LIMIT 10"],
  ["История каталога", "SELECT * FROM catalog_history ORDER BY id DESC LIMIT 5"],
  ["История принтеров", "SELECT * FROM printer_history LIMIT 10"],
  ["Планы этажей", "SELECT * FROM floor_plans LIMIT 10"]
];

for (const [title, sql] of queries) {
  console.log(`\n========== ${title} ==========`);

  const result = db.exec(sql);

  if (result.length) {
    console.log(result[0].columns.join(" | "));

    for (const row of result[0].values) {
      console.log(row.join(" | "));
    }
  } else {
    console.log("Нет записей");
  }
}

db.close();
