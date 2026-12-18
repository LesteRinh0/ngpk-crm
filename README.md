# NGPK CRM

NGPK CRM is a React + Vite frontend with an Express API backed by PostgreSQL (Neon).

## Requirements

- Node.js **20.19+** or **22.12+**.
- npm.
- A PostgreSQL database. The production database used by the current project is hosted on Neon.

## Local development

1. Install dependencies:

   ```powershell
   npm install
   ```

2. Create a local environment file:

   ```powershell
   Copy-Item .env.example .env
   ```

3. Open `.env` and set the real `DATABASE_URL`, `EDIT_PASSWORD`, `ADMIN_PASSWORD`, `MAP_PASSWORD`, and `SESSION_SECRET`. Do not commit `.env`.

4. Start the API and frontend together:

   ```powershell
   npm run dev
   ```

5. Open [http://127.0.0.1:5173](http://127.0.0.1:5173).

The Vite development server proxies `/api` requests to the PostgreSQL API on port `3002` by default. Change `PG_API_PORT` in `.env` only when you need a different local API port.

## Checks

With the API running and the environment variables configured, open a second terminal and run:

```powershell
npm run test:pg:integration
```

The integration test authenticates as editor and owner and exercises model, cartridge, compatibility, printer, history, and role-restriction endpoints. It creates temporary test records and attempts to remove them during cleanup. Run it against a development/test database where possible.

Type check and production frontend build:

```powershell
npm run check:types
npm run build
```

## PostgreSQL configuration

The schema is in `server/schema.sql`; PostgreSQL-specific triggers are in `server/triggers.sql`. The current Neon database has already been initialized and populated. Do not re-run the one-time SQLite import against the live database.

## Access control

The API issues signed, HttpOnly session cookies after password verification. Editor and owner sessions have different permissions. Sessions expire after eight hours. Keep all passwords and the session signing key in the hosting provider's environment settings, not in source control.

## Vercel deployment

The Vercel entrypoint is the root `index.ts`, which exports the Express PostgreSQL API as a Vercel Function. The frontend is built with Vite and copied into `public/` for Vercel's CDN.

In Vercel Project Settings:
- Framework Preset: **Express** (or **Other** if Express is not offered in the selector).
- Build Command: `npm run build:vercel`.
- Output Directory: leave empty.
- Root Directory: leave empty.

Required Environment Variables for Production (and Preview, if you use it): `DATABASE_URL`, `EDIT_PASSWORD`, and `ADMIN_PASSWORD`. `MAP_PASSWORD` is optional and defaults to `ADMIN_PASSWORD`. `SESSION_SECRET` is strongly recommended as an independent random signing key; if omitted, the API derives one from the two passwords. Vercel supplies `VERCEL=1`; do not set `PG_API_PORT` or `PORT`.

The Vercel Function and static frontend share one origin, so the existing browser requests to `/api/*` remain same-origin. For local development, continue using `npm run dev`.

## Data and secrets

- `.env`, `.env.*` (except the committed template `.env.example`), local SQLite databases, database backups, and generated exports are excluded by `.gitignore`.
- Never add credentials, database connection strings, user data exports, or database backups to commits.
- Removing a file from the current branch does not erase it from older Git commits. Historical database files must be removed separately from Git history if permanent removal is required.
