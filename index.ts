import express from "express";
import path from "node:path";
import postgresApi from "./server/pg-index.ts";

const app = express();
const publicDir = path.join(process.cwd(), "public");

// Serve the Vite production build and public assets from the same origin.
app.use(express.static(publicDir, {
  index: false,
  maxAge: "1h",
}));

// Keep all existing PostgreSQL API routes.
app.use(postgresApi);

// Client-side routes (for example /printers) must load the React application.
// API misses should remain API 404s instead of returning the HTML shell.
app.use((req, res, next) => {
  if (req.method !== "GET" && req.method !== "HEAD") return next();
  if (req.path === "/api" || req.path.startsWith("/api/")) return next();

  res.sendFile(path.join(publicDir, "index.html"), (error) => {
    if (error) next(error);
  });
});

export default app;
