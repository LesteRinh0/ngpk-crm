import { pool } from "./database.ts";

async function main() {
  const client = await pool.connect();

  try {
    await client.query("BEGIN");

    await client.query("CREATE SCHEMA ngpk_validation");
    await client.query("SET LOCAL search_path TO ngpk_validation");

    const fs = await import("node:fs/promises");

    const schema = await fs.readFile(
      new URL("./schema.sql", import.meta.url),
      "utf8",
    );

    const triggers = await fs.readFile(
      new URL("./triggers.sql", import.meta.url),
      "utf8",
    );

    await client.query(schema);
    await client.query(triggers);

    console.log("POSTGRES SCHEMA AND TRIGGERS VALID");

    await client.query("ROLLBACK");
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
    await pool.end();
  }
}

main().catch((error) => {
  console.error("VALIDATION ERROR:", error);
  process.exitCode = 1;
});