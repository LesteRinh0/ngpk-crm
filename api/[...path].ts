import app from "../server/pg-index.ts";

// Vercel deploys this catch-all route as a Node.js Function.
// Express keeps its existing /api/* route definitions for local and hosted use.
export default function handler(req: any, res: any) {
  const originalUrl = typeof req.url === "string" ? req.url : "/";
  if (originalUrl !== "/api" && !originalUrl.startsWith("/api/")) {
    req.url = `/api${originalUrl.startsWith("/") ? originalUrl : `/${originalUrl}`}`;
  }
  return app(req, res);
}
