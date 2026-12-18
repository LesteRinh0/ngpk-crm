
import "dotenv/config";
import pg from "pg";

const pool = new pg.Pool({
  connectionString: process.env.DATABASE_URL,
  ssl: { rejectUnauthorized: false },
});

try {
  const result = await pool.query(`
    SELECT
      current_database() AS database,
      current_user AS username,
      version() AS version
  `);

  console.log("NEON CONNECTION SUCCESS");
  console.log("Database:", result.rows[0].database);
  console.log("User:", result.rows[0].username);
  console.log("PostgreSQL:", result.rows[0].version);
} catch (error) {
  console.error("Connection failed:", error.message);
  process.exitCode = 1;
} finally {
  await pool.end();
}
