import express from "express";
import postgresApi from "./server/pg-index.ts";

// Import Express at the root so Vercel detects the native Express framework.
// Keep the existing PostgreSQL API routes and /api prefixes unchanged.
const app = express();
app.use(postgresApi);

export default app;
