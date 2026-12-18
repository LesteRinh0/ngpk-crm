
import { pool } from "./database.ts";

try {
  const result = await pool.query(`
    SELECT table_name
    FROM information_schema.tables
    WHERE table_schema = 'public'
    ORDER BY table_name
  `);

  console.log("Таблицы в Neon:");
  console.log(result.rows.length ? result.rows : "Пока таблиц нет.");
} catch (error) {
  console.error(error);
  process.exitCode = 1;
} finally {
  await pool.end();
}
