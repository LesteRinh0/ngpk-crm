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

3. Open `.env` and set the required `DATABASE_URL`, `EDIT_PASSWORD`, and `ADMIN_PASSWORD`. `MAP_PASSWORD` may be omitted (it defaults to `ADMIN_PASSWORD`); `SESSION_SECRET` is optional but recommended as an independent random signing key. Do not commit `.env`.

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

## Activity journal and staff display names

Staff continue to use the existing shared `EDIT_PASSWORD`; the owner continues to use `ADMIN_PASSWORD`. No separate accounts or passwords are created. On the first protected action, each person enters a display name (up to 48 characters). The browser remembers that name locally and pre-fills it at the next sign-in.

Successful sign-ins and successful create/update/move/delete/import/restore operations are recorded in the Neon `activity_log` table. For supported records, the journal stores before/after snapshots and a short summary. Open the map, use **Управление** with the owner password (or unlock the owner-only Printers section), then select **Журнал**. The API independently enforces owner-only access.

**Identity note:** display names are self-declared labels, not verified identities. Anyone with the shared editor password can choose any display name. The log reliably records which name and role were attached to a signed browser session, but it does not prove a real-world person's identity. Sessions expire after eight hours. Older sessions without a display name must sign in again.

## Vercel deployment

This repository uses Vercel's native **Express** integration. The root `index.ts` exports the PostgreSQL Express app from `server/pg-index.ts` as one Vercel Function. The app serves Vite output and public assets from `public/`, then falls back to `index.html` for client-side routes.

In Vercel Project Settings:
- Framework Preset: **Express** (or **Other** if Express is not offered).
- Build Command: `npm run build:vercel`.
- Output Directory: leave empty.
- Install Command: `npm ci`.
- Root Directory: leave empty.

Set these Environment Variables for Production (and Preview, if used): `DATABASE_URL`, `EDIT_PASSWORD`, and `ADMIN_PASSWORD`. `MAP_PASSWORD` is optional and defaults to `ADMIN_PASSWORD`. `SESSION_SECRET` is strongly recommended as an independent random signing key; if omitted, the API derives one from the two passwords.

Vercel serves the static frontend from `public/` and sends API requests to the Express Function. For local development, continue using `npm run dev`.

## Data and secrets

- `.env`, `.env.*` (except the committed template `.env.example`), local SQLite databases, database backups, and generated exports are excluded by `.gitignore`.
- Never add credentials, database connection strings, user data exports, or database backups to commits.
- Removing a file from the current branch does not erase it from older Git commits. Historical database files must be removed separately from Git history if permanent removal is required.

## Restore room names and display numbers from the browser

Sign in to **Управление** on the map with the owner password. A **Вернуть кабинеты** action appears beside the management controls. It restores room names and display numbers from the committed floor plans after a confirmation prompt. The API checks the owner session again, creates a backup table named `rooms_labels_backup_*`, and updates only `rooms.name` and `rooms.display_number`. Printer records, printer locations, placement permissions, and history are left unchanged.

## Restore room names and display numbers

The source names and display labels are kept in the static floor plans under `src/`. To inspect differences between those source labels and Neon without changing any data, run:

```powershell
npm run restore:room-labels
```

Only after checking the preview, restore room names and display numbers with:

```powershell
npm run restore:room-labels -- --apply
```

The script backs up the `rooms` table into a timestamped `rooms_labels_backup_*` table, then updates only `rooms.name` and `rooms.display_number` for rooms matched by their stable `map_key`. Printer records, room placement permissions, printer locations, and history are not changed. The script aborts if a plan key is missing from Neon.
