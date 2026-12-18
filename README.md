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

3. Open `.env` and set `DATABASE_URL` and `ADMIN_PASSWORD`. The latter is used only once to create the first owner account after the personal-account update is deployed. `SESSION_SECRET` is recommended as an independent random signing key. The old `EDIT_PASSWORD` variable is no longer used for daily sign-in. Do not commit `.env`.

4. Start the API and frontend together:

   ```powershell
   npm run dev
   ```

5. Open [http://127.0.0.1:5173](http://127.0.0.1:5173).

The Vite development server proxies `/api` requests to the PostgreSQL API on port `3002` by default. Change `PG_API_PORT` in `.env` only when you need a different local API port.

## Checks

With the API running against a development/test Neon database, set `PG_API_TEST_OWNER_USERNAME` and `PG_API_TEST_OWNER_PASSWORD` in `.env` to an existing active owner account, then open a second terminal and run:

```powershell
npm run test:pg:integration
```

The integration test signs in as the owner, creates a temporary editor account, tests role restrictions and model/cartridge/compatibility/printer operations, verifies the activity journal, then deactivates the temporary account. Run it against a development/test database, not production.

Type check and production frontend build:

```powershell
npm run check:types
npm run build
```

## PostgreSQL configuration

The schema is in `server/schema.sql`; PostgreSQL-specific triggers are in `server/triggers.sql`. The current Neon database has already been initialized and populated. Do not re-run the one-time SQLite import against the live database.

## Personal accounts and access control

The CRM uses individual staff accounts instead of the shared editor password. Sessions are signed and stored in an HttpOnly cookie, expire after eight hours, and are checked against the active account in Neon. The browser can stay signed in across refreshes until the session expires or the user signs out.

On the first visit after this feature is deployed, if there are no staff accounts yet, the CRM asks for the existing `ADMIN_PASSWORD` once. The owner then creates a personal login, enters their full name, and chooses a new password of at least 10 characters. This is a one-time bootstrap; after the first owner exists, the shared `ADMIN_PASSWORD` and `EDIT_PASSWORD` no longer grant daily access to the CRM.

The owner manages accounts in **Сотрудники**: create a login, set the employee's full name and password, assign **Редактор** or **Владелец**, update details/passwords, or deactivate an account. Deactivated accounts lose access to API mutations immediately. At least one active owner must remain. Usernames are unique; passwords are stored as scrypt hashes and are never returned by the API.

Editors can sign in once and edit rooms, add/move printers, and work with the catalog without entering their password for every operation. Owner-only access includes the full printer-management section, the activity journal, staff administration, and restore actions. Public map reading remains available without signing in.

## Activity journal

Successful logins and successful create/update/move/delete/import/restore operations are recorded in the Neon `activity_log` table. For supported records, the journal stores before/after snapshots and a short summary. The journal stores the account ID, unique username, full name, and role, so entries can be distinguished even if two staff members have similar names. Open **Журнал** from an owner account.

Existing journal entries from the shared-password period remain available; their username/account ID fields are empty because those values were not recorded at the time. Existing shared-password sessions are intentionally invalidated when the new personal-account session format is deployed.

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
