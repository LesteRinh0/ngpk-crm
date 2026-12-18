
import { testDatabaseConnection, pool } from "./database.ts";

try {
  const result = await testDatabaseConnection();

  console.log("NEON CONNECTION SUCCESS");
  console.log("Database:", result.database);
  console.log("Server time:", result.server_time);
} catch (error) {
  console.error("NEON CONNECTION ERROR:", error);
  process.exitCode = 1;
} finally {
  await pool.end();
}
