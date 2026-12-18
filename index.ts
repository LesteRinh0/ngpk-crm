import express from "express";
import postgresApi from "./server/pg-index.ts";

// Vercel detects this root Express entrypoint and deploys it as a Function.
// Static Vite output is copied into /public by the build:vercel script.
const app = express();
app.use(postgresApi);

export default app;
