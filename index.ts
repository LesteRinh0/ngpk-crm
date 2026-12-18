import app from "./server/pg-index.ts";

// Vercel detects this root Express entrypoint and deploys the entire API
// as one Function. Static Vite output is served separately from /public.
export default app;
