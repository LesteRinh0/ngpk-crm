
import { pool } from "./server/database.ts";
import fs from "node:fs";

const schemaPath = "./server/schema.sql";
const exportPath = "./data/printoffice-export.json";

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
];

const identityTables = [
  "buildings",
  "floors",
  "rooms",
  "plan_transitions",
  "printer_models",
  "cartridges",
  "compatibility",
  "manufacturers",
  "printers",
  "printer_history",
];

const expectedTotal = 7075;

async function main() {
  if (!fs.existsSync(schemaPath)) {
    throw new Error(`Не найдена схема: ${schemaPath}`);
  }

  if (!fs.existsSync(exportPath)) {
    throw new Error(`Не найден экспорт: ${exportPath}`);
  }

  const schema = fs.readFileSync(schemaPath, "utf8");
  const data = JSON.parse(fs.readFileSync(exportPath, "utf8"));

  console.log(
    "catalog_history пропускается:",
    data.catalog_history?.length ?? 0,
    "записей",
  );

  const actualTotal = tables.reduce(
    (sum, table) => sum + (data[table]?.length ?? 0),
    0,
  );

  if (actualTotal !== expectedTotal) {
    throw new Error(
      `Неверное количество записей: ${actualTotal}, ожидалось ${expectedTotal}`,
    );
  }

  const client = await pool.connect();

  try {
    await client.query("BEGIN");

    // Создаём таблицы.
    await client.query(schema);

    // Переносим данные в порядке зависимостей.
    for (const table of tables) {
      const rows = data[table];

      if (!Array.isArray(rows)) {
        throw new Error(`Нет данных для таблицы ${table}`);
      }

      if (rows.length === 0) {
        console.log(`${table}: 0`);
        continue;
      }

      const columns = Object.keys(rows[0]);
      const columnNames = columns.map((c) => `"${c}"`).join(", ");
      const placeholders = columns.map((_, i) => `$${i + 1}`).join(", ");

      const insertSql = `
        INSERT INTO "${table}" (${columnNames})
        VALUES (${placeholders})
      `;

      for (const row of rows) {
        await client.query(
          insertSql,
          columns.map((column) => row[column]),
        );
      }

      console.log(`${table}: ${rows.length}`);
    }

    // Восстанавливаем счётчики только для числовых ID.
    for (const table of identityTables) {
      if (data[table].length === 0) continue;

      await client.query(
        `
          SELECT setval(
            pg_get_serial_sequence($1, 'id')::regclass,
            (SELECT MAX(id)::bigint FROM "${table}"),
            true
          )
        `,
        [table],
      );
    }

    // Проверяем количество записей.
    console.log("\nПроверка количества записей:");

    for (const table of tables) {
      const result = await client.query(
        `SELECT COUNT(*)::int AS count FROM "${table}"`,
      );

      const actual = result.rows[0].count;
      const expected = data[table].length;

      console.log(`${table}: ${actual} / ${expected}`);

      if (actual !== expected) {
        throw new Error(
          `Количество записей не совпадает в таблице ${table}`,
        );
      }
    }

    // Проверяем внешние ключи.
    const foreignKeyCheck = await client.query(`
      SELECT
        conrelid::regclass AS table_name,
        conname AS constraint_name
      FROM pg_constraint
      WHERE contype = 'f'
        AND connamespace = current_schema()::regnamespace
        AND convalidated = false
    `);

    if (foreignKeyCheck.rows.length > 0) {
      throw new Error(
        "Обнаружены непроверенные внешние ключи: " +
          JSON.stringify(foreignKeyCheck.rows),
      );
    }

    await client.query("COMMIT");

    console.log("\nIMPORT SUCCESS");
    console.log("Total imported:", actualTotal);
    console.log("catalog_history: skipped");
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
    await pool.end();
  }
}

main().catch((error) => {
  console.error("\nIMPORT ERROR:", error);
  process.exitCode = 1;
});
