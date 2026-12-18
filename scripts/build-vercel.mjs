import { execFileSync } from "node:child_process";
import { cp, mkdir, rm } from "node:fs/promises";
import path from "node:path";

const root = process.cwd();
const publicDir = path.join(root, "public");
const distDir = path.join(root, "dist");

// Remove only generated Vite output from a previous deployment.
// Keep source assets (geometry, logo, etc.) in public/.
await rm(path.join(publicDir, "index.html"), { force: true });
await rm(path.join(publicDir, "assets"), { recursive: true, force: true });

// Build the React/Vite frontend.
execFileSync("npm", ["run", "build"], {
  cwd: root,
  stdio: "inherit",
  shell: process.platform === "win32",
});

// Vercel serves /public through its CDN while the root Express app handles API.
await mkdir(publicDir, { recursive: true });
await cp(distDir, publicDir, { recursive: true, force: true });

console.log("Vercel frontend assets prepared in /public.");
