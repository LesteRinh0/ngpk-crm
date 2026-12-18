import { pool } from "./database.ts";

async function main() {
  try {
    const result = await pool.query(`
      SELECT
        conrelid::regclass AS table_name,
        conname AS constraint_name
      FROM pg_constraint
      WHERE contype = 'f'
        AND connamespace = current_schema()::regnamespace
    `);

    console.log("Внешние ключи PostgreSQL:");
    console.table(result.rows);

    const counts = await pool.query(`
      SELECT
        (SELECT COUNT(*) FROM buildings) AS buildings,
        (SELECT COUNT(*) FROM rooms) AS rooms,
        (SELECT COUNT(*) FROM printer_models) AS printer_models,
        (SELECT COUNT(*) FROM cartridges) AS cartridges,
        (SELECT COUNT(*) FROM compatibility) AS compatibility,
        (SELECT COUNT(*) FROM printers) AS printers
    `);

    console.log("Контрольные количества:");
    console.table(counts.rows);
  } finally {
    await pool.end();
  }
}

main().catch(console.error);