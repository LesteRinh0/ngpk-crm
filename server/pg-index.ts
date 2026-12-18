
import express from "express";
import { createHash, createHmac, randomBytes, randomUUID, scryptSync, timingSafeEqual } from "node:crypto";
import { pool } from "./database.ts";
import { searchExternalCatalog } from "./catalogSources.ts";
import { createActivityAuditMiddleware, ensureActivityTable, writeActivity } from "./activity.ts";
import { floorPlans } from "../src/floorPlans.ts";
import { corpus1FloorPlans } from "../src/corpus1Plans.ts";
import { upmFloorPlans } from "../src/upmPlans.ts";
import { workshopsFloor1Plan } from "../src/plans/corpus-2/workshops/floor-1.ts";
import { workshopsFloor2Plan } from "../src/plans/corpus-2/workshops/floor-2.ts";

const roomLabelPlans = [
  ...Object.values(floorPlans),
  ...Object.values(corpus1FloorPlans),
  ...Object.values(upmFloorPlans),
  workshopsFloor1Plan,
  workshopsFloor2Plan,
];

const app = express();

app.use(express.json({ limit: "15mb" }));


// -----------------------------------------------------------------------------
// Shared staff identity (USER_PASSWORD) and separate browser-session admin access.
// ----------------------------------------------------------------------------- 
const USER_COOKIE = "ngpk_user";
const ADMIN_COOKIE = "ngpk_admin";
const USER_TTL_SECONDS = 24 * 60 * 60;
const ADMIN_TTL_SECONDS = 24 * 60 * 60;
const userPassword = String(process.env.USER_PASSWORD || process.env.EDIT_PASSWORD || "");
const adminPassword = String(process.env.ADMIN_PASSWORD || "");
const sessionSecret = String(
  process.env.SESSION_SECRET ||
  createHash("sha256").update(`${adminPassword}|${userPassword}|NGPK-CRM`).digest("hex"),
);

type UserSession = {
  userId: string;
  username: string;
  role: "editor" | "owner";
  exp: number;
  displayName: string;
  authVersion: number;
  sessionId: string;
};

function normalizeDisplayName(value: unknown): string {
  return String(value ?? "").replace(/[\\u0000-\\u001f\\u007f]/g, " ").replace(/\\s+/g, " ").trim().slice(0, 80);
}
function passwordMatches(input: unknown, expected: string): boolean {
  if (!expected) return false;
  const a = createHash("sha256").update(String(input ?? "")).digest();
  const b = createHash("sha256").update(expected).digest();
  return timingSafeEqual(a, b);
}
function signPayload(payload: Record<string, unknown>): string {
  const encoded = Buffer.from(JSON.stringify(payload)).toString("base64url");
  const signature = createHmac("sha256", sessionSecret).update(encoded).digest("base64url");
  return `${encoded}.${signature}`;
}
function readSignedCookie(req: express.Request, name: string): any | null {
  const cookie = String(req.headers.cookie || "").split(";").map(x => x.trim()).find(x => x.startsWith(`${name}=`));
  if (!cookie) return null;
  try {
    const token = decodeURIComponent(cookie.slice(name.length + 1));
    const [payload, signature] = token.split(".");
    if (!payload || !signature) return null;
    const expected = createHmac("sha256", sessionSecret).update(payload).digest();
    const actual = Buffer.from(signature, "base64url");
    if (actual.length !== expected.length || !timingSafeEqual(actual, expected)) return null;
    const data = JSON.parse(Buffer.from(payload, "base64url").toString("utf8"));
    if (!Number.isFinite(Number(data.exp)) || Number(data.exp) < Math.floor(Date.now() / 1000)) return null;
    return data;
  } catch { return null; }
}
function readSession(req: express.Request): UserSession | null {
  const data = readSignedCookie(req, USER_COOKIE);
  if (!data || data.kind !== "user" || !data.displayName || !data.sessionId) return null;
  return {
    userId: String(data.userId || ""),
    username: String(data.displayName),
    role: "editor",
    exp: Number(data.exp),
    displayName: normalizeDisplayName(data.displayName),
    authVersion: 1,
    sessionId: String(data.sessionId),
  };
}
function hasAdminAccess(req: express.Request): boolean {
  const data = readSignedCookie(req, ADMIN_COOKIE);
  return Boolean(data && data.kind === "admin");
}
function cookieBase(): string {
  return `HttpOnly; SameSite=Lax; Path=/${process.env.NODE_ENV === "production" ? "; Secure" : ""}`;
}
function issueUserSession(res: express.Response, session: UserSession): void {
  res.setHeader("Set-Cookie", `${USER_COOKIE}=${encodeURIComponent(signPayload({ kind: "user", ...session }))}; ${cookieBase()}; Max-Age=${USER_TTL_SECONDS}`);
}
function issueAdminSession(res: express.Response): void {
  const exp = Math.floor(Date.now() / 1000) + ADMIN_TTL_SECONDS;
  // No Max-Age/Expires: this cookie is removed when the browser session closes.
  res.append("Set-Cookie", `${ADMIN_COOKIE}=${encodeURIComponent(signPayload({ kind: "admin", exp, sessionId: randomUUID() }))}; ${cookieBase()}`);
}
function clearCookie(res: express.Response, name: string): void {
  res.append("Set-Cookie", `${name}=; ${cookieBase()}; Max-Age=0`);
}
function clearUserSession(res: express.Response): void { clearCookie(res, USER_COOKIE); }
function clearAdminSession(res: express.Response): void { clearCookie(res, ADMIN_COOKIE); }

async function getActiveSessionUser(req: express.Request) {
  const session = readSession(req);
  return session ? { session, user: { id: session.userId, username: session.username, display_name: session.displayName, role: "editor", auth_version: 1, is_active: true } } : null;
}

function isAdminOnlyRequest(req: express.Request): boolean {
  const path = req.path;
  if (path.startsWith("/api/admin/")) return true;
  if (path === "/api/printers" && req.method !== "GET" && req.method !== "HEAD") return true;
  if (path.startsWith("/api/printers/") && req.method !== "GET" && req.method !== "HEAD") return true;
  if (path === "/api/admin/restore-room-labels") return true;
  return false;
}

async function writeAccess(req: express.Request, res: express.Response, next: express.NextFunction) {
  if (req.path.startsWith("/api/auth/") || req.method === "OPTIONS" ||
      req.path.endsWith("/import-preview") || req.path.endsWith("/external-preview")) return next();
  if (isAdminOnlyRequest(req) && !hasAdminAccess(req)) {
    return res.status(403).json({ error: "Для этого раздела требуется пароль администратора." });
  }
  if (req.method === "GET" || req.method === "HEAD") return next();
  const session = readSession(req);
  if (!session) {
    clearUserSession(res);
    return res.status(401).json({ error: "Сеанс завершён. Введите ФИО и общий пароль." });
  }
  next();
}
app.use(writeAccess);
app.use(createActivityAuditMiddleware(pool, (req) => readSession(req)));

app.get("/api/auth/status", (_req, res) => res.json({ setupRequired: false }));

app.get("/api/auth/me", (req, res) => {
  const session = readSession(req);
  if (!session) return res.status(401).json({ error: "Сеанс завершён. Введите ФИО и пароль." });
  res.json({ ok: true, user: { displayName: session.displayName, role: "editor", expiresAt: session.exp } });
});

app.get("/api/auth/admin-status", (req, res) => res.json({ admin: hasAdminAccess(req) }));

app.post("/api/auth/login", async (req, res) => {
  const displayName = normalizeDisplayName(req.body?.displayName);
  const password = String(req.body?.password || "");
  if (!displayName) return res.status(400).json({ error: "Укажите ФИО." });
  if (!passwordMatches(password, userPassword)) return res.status(401).json({ error: "Неверный общий пароль." });
  const session: UserSession = {
    userId: randomUUID(),
    username: displayName,
    role: "editor",
    exp: Math.floor(Date.now() / 1000) + USER_TTL_SECONDS,
    displayName,
    authVersion: 1,
    sessionId: randomUUID(),
  };
  try {
    await writeActivity(pool, {
      session,
      action: "login",
      entityType: "session",
      summary: "Вошёл в НГПК CRM",
      requestData: {},
      requestMethod: "POST",
      requestPath: req.path,
    });
  } catch (error) { console.error("Login activity log failed:", error); }
  issueUserSession(res, session);
  return res.json({ ok: true, user: { displayName, role: "editor", expiresAt: session.exp } });
});

app.post("/api/auth/admin-login", (req, res) => {
  if (!passwordMatches(req.body?.password, adminPassword))
    return res.status(401).json({ error: "Неверный пароль администратора." });
  issueAdminSession(res);
  res.json({ ok: true, admin: true });
});

app.post("/api/auth/logout", (_req, res) => {
  clearUserSession(res);
  clearAdminSession(res);
  res.json({ ok: true });
});
app.post("/api/auth/admin-logout", (_req, res) => {
  clearAdminSession(res);
  res.json({ ok: true });
});

async function requireOwner(req: express.Request, res: express.Response) {
  if (!hasAdminAccess(req)) {
    res.status(403).json({ error: "Требуется пароль администратора." });
    return null;
  }
  return { session: readSession(req) };
}

app.get("/api/admin/users", async (req, res) => {
  try {
    if (!(await requireOwner(req, res))) return;
    await ensureUsersTable();
    const result = await pool.query(
      "SELECT id, username, display_name, role, is_active, created_at, updated_at FROM app_users ORDER BY is_active DESC, display_name ASC",
    );
    res.json({ items: result.rows.map((user: any) => ({ ...user, id: String(user.id) })) });
  } catch (error) {
    console.error("User list failed:", error);
    res.status(500).json({ error: "Не удалось загрузить список сотрудников." });
  }
});

app.post("/api/admin/users", async (req, res) => {
  try {
    if (!(await requireOwner(req, res))) return;
    const username = normalizeUsername(req.body?.username);
    const displayName = normalizeDisplayName(req.body?.displayName);
    const password = String(req.body?.password || "");
    const role: UserRole = req.body?.role === "owner" ? "owner" : "editor";
    if (!validUsername(username)) return res.status(400).json({ error: "Логин: от 3 до 32 букв, цифр или символов . _ -" });
    if (!displayName) return res.status(400).json({ error: "Укажите ФИО сотрудника." });
    if (password.length < 10) return res.status(400).json({ error: "Пароль должен содержать не менее 10 символов." });
    const result = await pool.query(
      "INSERT INTO app_users(username, display_name, password_hash, role) VALUES ($1,$2,$3,$4) RETURNING id, username, display_name, role, is_active, created_at",
      [username, displayName, hashUserPassword(password), role],
    );
    res.status(201).json({ user: { ...result.rows[0], id: String(result.rows[0].id) } });
  } catch (error: any) {
    if (error?.code === "23505") return res.status(409).json({ error: "Такой логин уже занят." });
    console.error("User create failed:", error);
    res.status(500).json({ error: "Не удалось создать учётную запись." });
  }
});

app.patch("/api/admin/users/:id", async (req, res) => {
  try {
    if (!(await requireOwner(req, res))) return;
    const id = String(req.params.id || "");
    const existingResult = await pool.query(
      "SELECT id, username, display_name, role, is_active, password_hash FROM app_users WHERE id=$1",
      [id],
    );
    const existing = existingResult.rows[0];
    if (!existing) return res.status(404).json({ error: "Сотрудник не найден." });

    const displayName = req.body?.displayName === undefined
      ? existing.display_name
      : normalizeDisplayName(req.body.displayName);
    const role: UserRole = req.body?.role === "owner" || req.body?.role === "editor"
      ? req.body.role
      : existing.role;
    const isActive = req.body?.isActive === undefined ? existing.is_active : Boolean(req.body.isActive);
    const newPassword = String(req.body?.password || "");
    if (!displayName) return res.status(400).json({ error: "Укажите ФИО сотрудника." });
    if (newPassword && newPassword.length < 10)
      return res.status(400).json({ error: "Новый пароль должен содержать не менее 10 символов." });

    if (existing.role === "owner" && existing.is_active && (role !== "owner" || !isActive)) {
      const owners = await pool.query(
        "SELECT COUNT(*)::int AS total FROM app_users WHERE role='owner' AND is_active=TRUE",
      );
      if (Number(owners.rows[0]?.total || 0) <= 1)
        return res.status(400).json({ error: "Нельзя отключить или понизить последнего активного владельца." });
    }

    const passwordHash = newPassword ? hashUserPassword(newPassword) : existing.password_hash;
    const result = await pool.query(
      "UPDATE app_users SET display_name=$1, role=$2, is_active=$3, password_hash=$4, auth_version=auth_version+1, updated_at=CURRENT_TIMESTAMP WHERE id=$5 RETURNING id, username, display_name, role, is_active, updated_at",
      [displayName, role, isActive, passwordHash, id],
    );
    res.json({ user: { ...result.rows[0], id: String(result.rows[0].id) } });
  } catch (error) {
    console.error("User update failed:", error);
    res.status(500).json({ error: "Не удалось обновить учётную запись." });
  }
});

app.get("/api/admin/activity", async (req, res) => {
  try {
    const active = await getActiveSessionUser(req);
    if (!active || active.session.role !== "owner") {
      return res.status(403).json({ error: "Журнал доступен только владельцу." });
    }
    await ensureActivityTable(pool);
    const limit = Math.max(1, Math.min(200, Number(req.query.limit) || 100));
    const offset = Math.max(0, Number(req.query.offset) || 0);
    const [items, count] = await Promise.all([
      pool.query(
        `SELECT id, actor_user_id, actor_username, actor_name, actor_role, action, entity_type, entity_id, summary,
                before_data, after_data, request_data, request_method, request_path, created_at
           FROM activity_log
          ORDER BY created_at DESC, id DESC
          LIMIT $1 OFFSET $2`,
        [limit, offset],
      ),
      pool.query("SELECT COUNT(*)::int AS total FROM activity_log"),
    ]);
    res.json({ items: items.rows, total: Number(count.rows[0]?.total || 0), limit, offset });
  } catch (error) {
    console.error("Activity read failed:", error);
    res.status(500).json({ error: "Не удалось загрузить журнал действий." });
  }
});

// Restore room names and visible numbers from the version-controlled floor plans.
// The operation is owner-only, transactional, and creates a full rooms snapshot first.
app.post("/api/admin/restore-room-labels", async (_req, res) => {
  const expectedByKey = new Map<string, { mapKey: string; name: string; displayNumber: string | null }>();

  for (const plan of roomLabelPlans) {
    for (const room of plan?.rooms ?? []) {
      const mapKey = String(room.key || "").trim();
      if (!mapKey) continue;

      const expected = {
        mapKey,
        name: String(room.name ?? ""),
        displayNumber: room.displayNumber?.trim() || null,
      };
      const previous = expectedByKey.get(mapKey);
      if (previous && (
        previous.name !== expected.name ||
        previous.displayNumber !== expected.displayNumber
      )) {
        return res.status(500).json({
          error: `В планах найдены противоречивые данные для помещения ${mapKey}.`,
        });
      }
      expectedByKey.set(mapKey, expected);
    }
  }

  const expected = [...expectedByKey.values()];
  if (!expected.length) {
    return res.status(500).json({ error: "Не удалось получить исходные помещения из планов." });
  }

  const keys = expected.map((item) => item.mapKey);
  const names = expected.map((item) => item.name);
  const displayNumbers = expected.map((item) => item.displayNumber);
  const backupTable = `rooms_labels_backup_${randomUUID().replace(/-/g, "")}`;
  const client = await pool.connect();

  try {
    await client.query("BEGIN");

    const matchedResult = await client.query(
      "SELECT COUNT(*)::int AS matched FROM rooms WHERE map_key = ANY($1::text[])",
      [keys],
    );
    const matched = Number(matchedResult.rows[0]?.matched || 0);
    if (!matched) {
      await client.query("ROLLBACK");
      return res.status(404).json({
        error: "В Neon не найдены помещения, соответствующие исходным планам.",
      });
    }

    await client.query(`CREATE TABLE "${backupTable}" AS SELECT * FROM rooms`);
    const updatedResult = await client.query(
      `UPDATE rooms AS target
          SET name = source.name,
              display_number = source.display_number
         FROM unnest($1::text[], $2::text[], $3::text[])
              AS source(map_key, name, display_number)
        WHERE target.map_key = source.map_key
          AND (
            target.name IS DISTINCT FROM source.name
            OR target.display_number IS DISTINCT FROM source.display_number
          )
        RETURNING target.id`,
      [keys, names, displayNumbers],
    );

    await client.query("COMMIT");
    res.json({
      ok: true,
      matched,
      missing: expected.length - matched,
      updated: updatedResult.rowCount ?? 0,
      backupTable,
    });
  } catch (error) {
    await client.query("ROLLBACK").catch(() => undefined);
    console.error("Room label restore failed:", error);
    res.status(500).json({ error: "Не удалось восстановить названия и номера помещений." });
  } finally {
    client.release();
  }
});

app.get("/api/health", async (_req, res) => {
  try {
    const result = await pool.query(`
      SELECT
        current_database() AS database,
        NOW() AS server_time
    `);

    res.json({
      ok: true,
      database: result.rows[0].database,
      serverTime: result.rows[0].server_time,
    });
  } catch (error) {
    console.error("Database health check failed:", error);
    res.status(500).json({ ok: false, error: "Database unavailable" });
  }
});

app.get("/api/buildings", async (_req, res) => {
  try {
    const result = await pool.query(
      "SELECT id, name FROM buildings ORDER BY id",
    );
    res.json(result.rows);
  } catch (error) {
    console.error(error);
    res.status(500).json({ error: "Не удалось получить здания" });
  }
});

app.get("/api/rooms", async (_req, res) => {
  try {
    const result = await pool.query(`
      SELECT
        r.id,
        r.number,
        r.name,
        r.floor_id,
        r.map_key,
        r.section_id,
        r.display_number,
        r.printer_placement_allowed
      FROM rooms r
      ORDER BY r.floor_id, r.number
    `);
    res.json(result.rows);
  } catch (error) {
    console.error(error);
    res.status(500).json({ error: "Не удалось получить помещения" });
  }
});


app.get("/api/bootstrap", async (_req, res) => {
  try {
    const [
      buildings,
      floors,
      sections,
      plans,
      transitions,
      rooms,
      models,
      cartridges,
      compatibility,
      printers,
      printerHistory,
    ] = await Promise.all([
      pool.query("SELECT * FROM buildings ORDER BY id"),
      pool.query("SELECT * FROM floors ORDER BY id"),
      pool.query("SELECT * FROM building_sections ORDER BY id"),
      pool.query("SELECT * FROM floor_plans ORDER BY id"),
      pool.query("SELECT * FROM plan_transitions ORDER BY id"),
      pool.query(`
        SELECT
          r.*,
          f.number AS floor_number,
          f.building_id,
          COALESCE(t.target_plan_id, '') AS transition_plan_id,
          COALESCE(t.target_room_id, 0) AS transition_room_id
        FROM rooms r
        JOIN floors f ON f.id = r.floor_id
        LEFT JOIN plan_transitions t ON t.source_room_id = r.id
        ORDER BY r.id
      `),
      pool.query("SELECT * FROM printer_models ORDER BY id"),
      pool.query("SELECT * FROM cartridges ORDER BY id"),
      pool.query("SELECT * FROM compatibility ORDER BY id"),
      pool.query(`
        SELECT
          p.*,
          pm.brand AS model_brand,
          pm.model AS model_name,
          r.number AS room_number
        FROM printers p
        LEFT JOIN printer_models pm ON pm.id = p.model_id
        LEFT JOIN rooms r ON r.id = p.room_id
        ORDER BY p.id
      `),
      pool.query("SELECT * FROM printer_history ORDER BY id DESC"),
    ]);

    res.json({
      buildings: buildings.rows,
      floors: floors.rows,
      sections: sections.rows,
      plans: plans.rows,
      transitions: transitions.rows,
      rooms: rooms.rows,
      models: models.rows,
      cartridges: cartridges.rows,
      compatibility: compatibility.rows,
      printers: printers.rows,
      printerHistory: printerHistory.rows,
    });
  } catch (error) {
    console.error("Bootstrap error:", error);
    res.status(500).json({ error: "Не удалось загрузить данные CRM" });
  }
});


app.patch("/api/rooms/:id/placement", async (req, res) => {
  try {
    const allowed = req.body.printerPlacementAllowed ? 1 : 0;

    const result = await pool.query(
      `UPDATE rooms
       SET printer_placement_allowed = $1
       WHERE id = $2
       RETURNING printer_placement_allowed`,
      [allowed, req.params.id],
    );

    if (result.rowCount === 0) {
      return res.status(404).json({ error: "Помещение не найдено" });
    }

    res.json({
      ok: true,
      printerPlacementAllowed:
        result.rows[0].printer_placement_allowed,
    });
  } catch (error) {
    console.error(error);
    res.status(500).json({ error: "Не удалось изменить настройки помещения" });
  }
});

app.patch("/api/rooms/:id", async (req, res) => {
  try {
    const displayNumber = String(req.body.displayNumber ?? "").trim();

    if (!displayNumber) {
      return res.status(400).json({
        error: "Укажите отображаемый номер помещения",
      });
    }

    const result = await pool.query(
      `UPDATE rooms
       SET name = $1, display_number = $2
       WHERE id = $3
       RETURNING display_number`,
      [
        String(req.body.name || "").trim(),
        displayNumber,
        req.params.id,
      ],
    );

    if (result.rowCount === 0) {
      return res.status(404).json({ error: "Помещение не найдено" });
    }

    res.json({
      ok: true,
      displayNumber: result.rows[0].display_number,
    });
  } catch (error) {
    console.error(error);
    res.status(500).json({ error: "Не удалось изменить помещение" });
  }
});




// Read-only catalog endpoints migrated from SQLite to PostgreSQL.
app.get("/api/catalog/models", async (req, res) => {
  try {
    const term = String(req.query.q || "").trim();
    const result = await pool.query(`
      SELECT m.*,
        (SELECT COUNT(*)::int FROM printers p WHERE p.model_id = m.id) AS printer_count,
        (SELECT COUNT(*)::int FROM compatibility x WHERE x.printer_model_id = m.id) AS cartridge_count
      FROM printer_models m
      WHERE $1 = '' OR concat_ws(' ', m.brand, m.model, m.aliases, m.notes) ILIKE '%' || $1 || '%'
      ORDER BY m.brand, m.model
    `, [term]);
    res.json(result.rows);
  } catch (error) {
    console.error(error);
    res.status(500).json({ error: "Не удалось получить модели каталога" });
  }
});

app.get("/api/catalog/cartridges", async (req, res) => {
  try {
    const term = String(req.query.q || "").trim();
    const result = await pool.query(`
      SELECT c.*,
        COALESCE(NULLIF(c.name, ''), c.model) AS display_name,
        COALESCE(NULLIF(c.manufacturer, ''), c.brand) AS display_manufacturer
      FROM cartridges c
      WHERE $1 = '' OR concat_ws(' ', c.name, c.model, c.article_number, c.manufacturer, c.brand) ILIKE '%' || $1 || '%'
      ORDER BY display_manufacturer, display_name
    `, [term]);
    res.json(result.rows);
  } catch (error) {
    console.error(error);
    res.status(500).json({ error: "Не удалось получить картриджи каталога" });
  }
});

app.get("/api/catalog/manufacturers", async (_req, res) => {
  try {
    const result = await pool.query("SELECT * FROM manufacturers ORDER BY name");
    res.json(result.rows);
  } catch (error) {
    console.error(error);
    res.status(500).json({ error: "Не удалось получить производителей" });
  }
});

// catalog_history intentionally is not migrated to Neon.
app.get("/api/catalog/history", (_req, res) => res.json([]));

app.get("/api/catalog/export", async (_req, res) => {
  try {
    const [manufacturers, models, cartridges, compatibility] = await Promise.all([
      pool.query("SELECT * FROM manufacturers ORDER BY name"),
      pool.query("SELECT * FROM printer_models ORDER BY brand, model"),
      pool.query("SELECT * FROM cartridges ORDER BY manufacturer, name"),
      pool.query("SELECT * FROM compatibility ORDER BY cartridge_id, printer_model_id"),
    ]);
    res.json({
      exportedAt: new Date().toISOString(),
      manufacturers: manufacturers.rows,
      models: models.rows,
      cartridges: cartridges.rows,
      compatibility: compatibility.rows,
    });
  } catch (error) {
    console.error(error);
    res.status(500).json({ error: "Не удалось экспортировать каталог" });
  }
});

app.get("/api/catalog/backup", (_req, res) => {
  res.status(410).json({
    error: "Резервное копирование SQLite отключено. Для Neon используйте резервные копии базы данных.",
  });
});

app.get("/api/catalog/cartridges/:id", async (req, res) => {
  try {
    const id = Number(req.params.id);
    const cartridge = await pool.query(`
      SELECT c.*,
        COALESCE(NULLIF(c.name, ''), c.model) AS display_name,
        COALESCE(NULLIF(c.manufacturer, ''), c.brand) AS display_manufacturer
      FROM cartridges c WHERE c.id = $1
    `, [id]);
    if (!cartridge.rowCount) return res.status(404).json({ error: "Картридж не найден" });

    const [compatibility, printers] = await Promise.all([
      pool.query(`
        SELECT x.*, m.brand, m.model
        FROM compatibility x
        JOIN printer_models m ON m.id = x.printer_model_id
        WHERE x.cartridge_id = $1
        ORDER BY x.kind, m.brand, m.model
      `, [id]),
      pool.query(`
        SELECT COUNT(*)::int AS count
        FROM printers p
        JOIN compatibility x ON x.printer_model_id = p.model_id
        WHERE x.cartridge_id = $1
      `, [id]),
    ]);
    res.json({
      ...cartridge.rows[0],
      compatibility: compatibility.rows,
      printer_count: printers.rows[0].count,
    });
  } catch (error) {
    console.error(error);
    res.status(500).json({ error: "Не удалось получить карточку картриджа" });
  }
});

app.get("/api/catalog/search/:cartridgeId", async (req, res) => {
  try {
    const id = Number(req.params.cartridgeId);
    const mode = req.query.mode === "installed" ? "installed" : "compatible";
    const condition = mode === "installed"
      ? "p.cartridge_id = $1"
      : "x.cartridge_id = $1";
    const result = await pool.query(`
      SELECT p.id AS printer_id, p.inventory AS inventory_number, p.serial_number,
        p.room_id, m.id AS printer_model_id, m.brand AS manufacturer,
        m.model AS model_name,
        ${mode === "installed" ? "'INSTALLED'" : "x.kind"} AS compatibility_type,
        COALESCE(NULLIF(c.name, ''), c.model) AS cartridge_name,
        COALESCE(NULLIF(ic.name, ''), ic.model) AS installed_cartridge_name,
        r.number AS room_number, r.map_key AS room_map_key, r.name AS room_name,
        f.id AS floor_id, f.number AS floor_number,
        b.id AS building_id, b.name AS building_name
      FROM printers p
      JOIN printer_models m ON m.id = p.model_id
      LEFT JOIN compatibility x ON x.printer_model_id = m.id AND x.cartridge_id = $1
      LEFT JOIN cartridges c ON c.id = x.cartridge_id
      LEFT JOIN cartridges ic ON ic.id = p.cartridge_id
      LEFT JOIN rooms r ON r.id = p.room_id
      LEFT JOIN floors f ON f.id = r.floor_id
      LEFT JOIN buildings b ON b.id = f.building_id
      WHERE ${condition}
      ORDER BY x.kind, b.name, f.number, r.number, p.inventory
    `, [id]);
    const models = mode === "compatible"
      ? await pool.query(`
          SELECT m.id, m.brand, m.model, x.kind
          FROM compatibility x
          JOIN printer_models m ON m.id = x.printer_model_id
          WHERE x.cartridge_id = $1
        `, [id])
      : { rows: [] };

    const byBuilding = await pool.query(`
      SELECT b.id, COALESCE(b.name, 'Местоположение не указано') AS name,
        COUNT(DISTINCT p.id)::int AS printer_count,
        COUNT(DISTINCT r.id)::int AS room_count
      FROM printers p
      LEFT JOIN rooms r ON r.id = p.room_id
      LEFT JOIN floors f ON f.id = r.floor_id
      LEFT JOIN buildings b ON b.id = f.building_id
      ${mode === "installed" ? "WHERE p.cartridge_id = $1" : "JOIN compatibility x ON x.printer_model_id = p.model_id AND x.cartridge_id = $1"}
      GROUP BY b.id
    `, [id]);
    const byFloor = await pool.query(`
      SELECT b.id AS building_id,
        COALESCE(b.name, 'Местоположение не указано') AS building_name,
        f.id AS floor_id, f.number AS floor_number,
        COUNT(DISTINCT p.id)::int AS printer_count,
        COUNT(DISTINCT r.id)::int AS room_count
      FROM printers p
      LEFT JOIN rooms r ON r.id = p.room_id
      LEFT JOIN floors f ON f.id = r.floor_id
      LEFT JOIN buildings b ON b.id = f.building_id
      ${mode === "installed" ? "WHERE p.cartridge_id = $1" : "JOIN compatibility x ON x.printer_model_id = p.model_id AND x.cartridge_id = $1"}
      GROUP BY b.id, f.id
    `, [id]);

    res.json({
      cartridgeId: id, mode, models: models.rows, printers: result.rows,
      exact: result.rows.filter(row => row.compatibility_type === "EXACT"),
      alternative: result.rows.filter(row => row.compatibility_type === "ALTERNATIVE"),
      byBuilding: byBuilding.rows, byFloor: byFloor.rows,
    });
  } catch (error) {
    console.error(error);
    res.status(500).json({ error: "Не удалось выполнить поиск совместимости" });
  }
});

app.get("/api/printers/:id/history", async (req, res) => {
  try {
    const result = await pool.query(
      "SELECT * FROM printer_history WHERE printer_id = $1 ORDER BY id DESC",
      [req.params.id],
    );
    res.json(result.rows);
  } catch (error) {
    console.error(error);
    res.status(500).json({ error: "Не удалось получить историю принтера" });
  }
});

app.get("/api/catalog/search-local", async (req, res) => {
  try {
    const term = String(req.query.q || "").trim();
    if (!term) return res.json({ models: [], cartridges: [], compatibility: [] });
    const [models, cartridges, compatibility] = await Promise.all([
      pool.query(`
        SELECT m.*, 'model' AS "matchType"
        FROM printer_models m
        WHERE concat_ws(' ', m.brand, m.model, m.aliases, m.notes) ILIKE '%' || $1 || '%'
        ORDER BY m.brand, m.model
      `, [term]),
      pool.query(`
        SELECT c.*, 'cartridge' AS "matchType"
        FROM cartridges c
        WHERE concat_ws(' ', c.manufacturer, c.name, c.model, c.article_number) ILIKE '%' || $1 || '%'
        ORDER BY c.manufacturer, c.name
      `, [term]),
      pool.query(`
        SELECT x.*, c.name AS cartridge_name, c.article_number, m.brand, m.model
        FROM compatibility x
        JOIN cartridges c ON c.id = x.cartridge_id
        JOIN printer_models m ON m.id = x.printer_model_id
        WHERE concat_ws(' ', c.name, c.article_number, m.brand, m.model) ILIKE '%' || $1 || '%'
        ORDER BY m.brand, m.model
      `, [term]),
    ]);
    res.json({ models: models.rows, cartridges: cartridges.rows, compatibility: compatibility.rows });
  } catch (error) {
    console.error(error);
    res.status(500).json({ error: "Не удалось выполнить поиск по локальному каталогу" });
  }
});



// -----------------------------------------------------------------------------
// Catalog write operations. These preserve the existing React API contract.
// -----------------------------------------------------------------------------

function cleanText(value: unknown): string {
  return String(value ?? "").trim();
}

function normalized(value: unknown): string {
  return cleanText(value).toLocaleLowerCase("ru-RU").replace(/[\s\-_.]+/g, "");
}

async function ensureManufacturer(client: any, name: string) {
  const value = cleanText(name);
  if (!value) return;
  await client.query(
    `INSERT INTO manufacturers(name) VALUES ($1)
     ON CONFLICT (lower(name)) DO NOTHING`,
    [value],
  );
}

async function inTransaction<T>(work: (client: any) => Promise<T>): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const result = await work(client);
    await client.query("COMMIT");
    return result;
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}

function sendWriteError(res: express.Response, error: unknown) {
  const message = error instanceof Error ? error.message : "Ошибка операции с базой данных";
  const pgCode = (error as any)?.code;
  if (pgCode === "23505") {
    return res.status(409).json({ error: "Запись с такими данными уже существует." });
  }
  if (pgCode === "23503") {
    return res.status(400).json({ error: "Нельзя выполнить операцию: запись используется или связанная запись не существует." });
  }
  if (pgCode === "23514" || pgCode === "22P02" || pgCode === "22003") {
    return res.status(400).json({ error: "Проверьте корректность введённых данных." });
  }
  return res.status(400).json({ error: message });
}

async function modelDuplicate(client: any, brand: string, model: string, exceptId?: number) {
  // Avoid nullable placeholder inference in PostgreSQL: create and update use
  // separate SQL shapes, so no untyped NULL parameter is ever sent.
  const result = exceptId == null
    ? await client.query(
        "SELECT id, brand, model, aliases FROM printer_models",
      )
    : await client.query(
        "SELECT id, brand, model, aliases FROM printer_models WHERE id <> $1::integer",
        [exceptId],
      );
  const target = normalized(brand + model);
  return result.rows.some((row: any) =>
    normalized(row.brand + row.model) === target ||
    String(row.aliases || "").split(/[\n;,]/).some((alias: string) => normalized(alias) === normalized(model)),
  );
}

// Extended catalog cartridge editor.
app.post("/api/catalog/cartridges", async (req, res) => {
  try {
    const d = req.body || {};
    const name = cleanText(d.name);
    const manufacturer = cleanText(d.manufacturer);
    if (!name) return res.status(400).json({ error: "Укажите название картриджа." });
    const result = await inTransaction(async (client) => {
      const inserted = await client.query(
        `INSERT INTO cartridges
         (brand, model, color, name, article_number, manufacturer, notes,
          cartridge_type, yield_pages, source_url, verified_at, compatibility_source)
         VALUES ($1,$2,$3,$2,$4,$1,$5,$6,$7,$8,$9,$10)
         RETURNING id`,
        [manufacturer, name, cleanText(d.color), cleanText(d.articleNumber), cleanText(d.notes),
         cleanText(d.type), Number(d.yieldPages) || null, cleanText(d.sourceUrl),
         cleanText(d.verifiedAt), cleanText(d.compatibilitySource)],
      );
      await ensureManufacturer(client, manufacturer);
      return inserted.rows[0].id;
    });
    res.json({ id: result });
  } catch (error) {
    console.error(error);
    sendWriteError(res, error);
  }
});

app.put("/api/catalog/cartridges/:id", async (req, res) => {
  try {
    const d = req.body || {};
    const name = cleanText(d.name);
    const manufacturer = cleanText(d.manufacturer);
    if (!name) return res.status(400).json({ error: "Укажите название картриджа." });
    const result = await pool.query(
      `UPDATE cartridges SET brand=$1, model=$2, color=$3, name=$2,
       article_number=$4, manufacturer=$1, notes=$5, cartridge_type=$6,
       yield_pages=$7, source_url=$8, verified_at=$9,
       compatibility_source=$10, updated_at=CURRENT_TIMESTAMP
       WHERE id=$11 RETURNING id`,
      [manufacturer, name, cleanText(d.color), cleanText(d.articleNumber), cleanText(d.notes),
       cleanText(d.type), Number(d.yieldPages) || null, cleanText(d.sourceUrl),
       cleanText(d.verifiedAt), cleanText(d.compatibilitySource), Number(req.params.id)],
    );
    if (!result.rowCount) return res.status(404).json({ error: "Картридж не найден." });
    await ensureManufacturer(pool, manufacturer);
    res.json({ ok: true });
  } catch (error) {
    console.error(error);
    sendWriteError(res, error);
  }
});

app.delete("/api/catalog/cartridges/:id", async (req, res) => {
  try {
    const id = Number(req.params.id);
    const result = await inTransaction(async (client) => {
      const linked = await client.query("SELECT 1 FROM compatibility WHERE cartridge_id=$1 LIMIT 1", [id]);
      if (linked.rowCount) throw new Error("Сначала удалите связи совместимости.");
      const installed = await client.query("SELECT 1 FROM printers WHERE cartridge_id=$1 LIMIT 1", [id]);
      if (installed.rowCount) throw new Error("Картридж установлен в физических принтерах. Сначала измените их данные.");
      return client.query("DELETE FROM cartridges WHERE id=$1 RETURNING id", [id]);
    });
    if (!result.rowCount) return res.status(404).json({ error: "Картридж не найден." });
    res.json({ ok: true });
  } catch (error) {
    console.error(error);
    sendWriteError(res, error);
  }
});

app.delete("/api/catalog/models/:id", async (req, res) => {
  try {
    const id = Number(req.params.id);
    const result = await inTransaction(async (client) => {
      const printers = await client.query("SELECT 1 FROM printers WHERE model_id=$1 LIMIT 1", [id]);
      if (printers.rowCount) throw new Error("Модель используется физическими принтерами. Переназначьте или удалите устройства.");
      const links = await client.query("SELECT 1 FROM compatibility WHERE printer_model_id=$1 LIMIT 1", [id]);
      if (links.rowCount) throw new Error("Сначала удалите связи совместимости этой модели.");
      return client.query("DELETE FROM printer_models WHERE id=$1 RETURNING id", [id]);
    });
    if (!result.rowCount) return res.status(404).json({ error: "Модель не найдена." });
    res.json({ ok: true });
  } catch (error) {
    console.error(error);
    sendWriteError(res, error);
  }
});

// Legacy delete path retained for compatibility with older UI calls.
app.delete("/api/models/:id", async (req, res) => {
  try {
    const id = Number(req.params.id);
    const result = await inTransaction(async (client) => {
      const printers = await client.query("SELECT 1 FROM printers WHERE model_id=$1 LIMIT 1", [id]);
      if (printers.rowCount) throw new Error("Модель используется физическими принтерами. Переназначьте или удалите устройства.");
      const links = await client.query("SELECT 1 FROM compatibility WHERE printer_model_id=$1 LIMIT 1", [id]);
      if (links.rowCount) throw new Error("Сначала удалите связи совместимости этой модели.");
      return client.query("DELETE FROM printer_models WHERE id=$1 RETURNING id", [id]);
    });
    if (!result.rowCount) return res.status(404).json({ error: "Модель не найдена." });
    res.json({ ok: true });
  } catch (error) {
    console.error(error);
    sendWriteError(res, error);
  }
});

app.post("/api/catalog/compatibility", async (req, res) => {
  try {
    const d = req.body || {};
    const cartridgeId = Number(d.cartridgeId);
    const modelId = Number(d.printerModelId);
    if (!cartridgeId || !modelId) return res.status(400).json({ error: "Выберите картридж и модель принтера." });
    const kind = d.type === "ALTERNATIVE" ? "ALTERNATIVE" : "EXACT";
    await pool.query(
      `INSERT INTO compatibility(cartridge_id, printer_model_id, kind, notes, compatibility_source)
       VALUES ($1,$2,$3,$4,$5)`,
      [cartridgeId, modelId, kind, cleanText(d.notes), cleanText(d.compatibilitySource)],
    );
    res.json({ ok: true });
  } catch (error) {
    console.error(error);
    if ((error as any)?.code === "23505") return res.status(409).json({ error: "Эта модель уже добавлена в совместимость." });
    sendWriteError(res, error);
  }
});

app.delete("/api/catalog/compatibility/:cartridgeId/:modelId", async (req, res) => {
  try {
    await pool.query(
      "DELETE FROM compatibility WHERE cartridge_id=$1 AND printer_model_id=$2",
      [Number(req.params.cartridgeId), Number(req.params.modelId)],
    );
    res.json({ ok: true });
  } catch (error) {
    console.error(error);
    sendWriteError(res, error);
  }
});

// Main model editor used by PrinterDialog and the catalog UI.
app.post("/api/models", async (req, res) => {
  try {
    const d = req.body || {};
    const brand = cleanText(d.brand);
    const model = cleanText(d.model);
    if (!model) return res.status(400).json({ error: "Укажите модель принтера." });
    const inserted = await inTransaction(async (client) => {
      if (await modelDuplicate(client, brand, model)) throw new Error("Такая модель уже есть в справочнике.");
      const result = await client.query(
        `INSERT INTO printer_models
         (brand, model, technology, notes, aliases, device_type, color_mode,
          print_format, source_url, verified_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING id`,
        [brand, model, cleanText(d.technology) || "Лазерный", String(d.notes ?? ""),
         Array.isArray(d.aliases) ? d.aliases.join("\\n") : String(d.aliases ?? ""),
         cleanText(d.deviceType), cleanText(d.colorMode), cleanText(d.printFormat),
         cleanText(d.sourceUrl), cleanText(d.verifiedAt)],
      );
      await ensureManufacturer(client, brand);
      return result.rows[0].id;
    });
    res.json({ id: inserted });
  } catch (error) {
    console.error(error);
    sendWriteError(res, error);
  }
});

app.put("/api/models/:id", async (req, res) => {
  try {
    const d = req.body || {};
    const id = Number(req.params.id);
    const brand = cleanText(d.brand);
    const model = cleanText(d.model);
    if (!model) return res.status(400).json({ error: "Укажите модель принтера." });
    const result = await inTransaction(async (client) => {
      if (await modelDuplicate(client, brand, model, id)) throw new Error("Такая модель уже есть в справочнике.");
      const updated = await client.query(
        `UPDATE printer_models SET brand=$1, model=$2, technology=$3, notes=$4,
         aliases=$5, device_type=$6, color_mode=$7, print_format=$8,
         source_url=$9, verified_at=$10, updated_at=CURRENT_TIMESTAMP
         WHERE id=$11 RETURNING id`,
        [brand, model, cleanText(d.technology) || "Лазерный", String(d.notes ?? ""),
         Array.isArray(d.aliases) ? d.aliases.join("\\n") : String(d.aliases ?? ""),
         cleanText(d.deviceType), cleanText(d.colorMode), cleanText(d.printFormat),
         cleanText(d.sourceUrl), cleanText(d.verifiedAt), id],
      );
      await ensureManufacturer(client, brand);
      return updated;
    });
    if (!result.rowCount) return res.status(404).json({ error: "Модель не найдена." });
    res.json({ ok: true });
  } catch (error) {
    console.error(error);
    sendWriteError(res, error);
  }
});

// Legacy simple cartridge editor used by the printer form.
app.post("/api/cartridges", async (req, res) => {
  try {
    const d = req.body || {};
    const brand = cleanText(d.brand);
    const model = cleanText(d.model);
    const result = await inTransaction(async (client) => {
      const inserted = await client.query(
        "INSERT INTO cartridges(brand,model,color,name,manufacturer) VALUES ($1,$2,$3,$2,$1) RETURNING id",
        [brand, model, cleanText(d.color) || "Чёрный",],
      );
      const id = inserted.rows[0].id;
      for (const item of Array.isArray(d.compatibility) ? d.compatibility : []) {
        await client.query(
          "INSERT INTO compatibility(cartridge_id,printer_model_id,kind) VALUES ($1,$2,$3)",
          [id, Number(item.modelId), item.kind === "ALTERNATIVE" || item.kind === "Альтернатива" ? "ALTERNATIVE" : "EXACT"],
        );
      }
      return id;
    });
    res.json({ id: result });
  } catch (error) {
    console.error(error);
    sendWriteError(res, error);
  }
});

app.put("/api/cartridges/:id", async (req, res) => {
  try {
    const d = req.body || {};
    const id = Number(req.params.id);
    await inTransaction(async (client) => {
      const updated = await client.query(
        "UPDATE cartridges SET brand=$1,model=$2,color=$3,name=$2,manufacturer=$1,updated_at=CURRENT_TIMESTAMP WHERE id=$4 RETURNING id",
        [cleanText(d.brand), cleanText(d.model), cleanText(d.color) || "Чёрный", id],
      );
      if (!updated.rowCount) throw new Error("Картридж не найден.");
      await client.query("DELETE FROM compatibility WHERE cartridge_id=$1", [id]);
      for (const item of Array.isArray(d.compatibility) ? d.compatibility : []) {
        await client.query(
          "INSERT INTO compatibility(cartridge_id,printer_model_id,kind) VALUES ($1,$2,$3)",
          [id, Number(item.modelId), item.kind === "ALTERNATIVE" || item.kind === "Альтернатива" ? "ALTERNATIVE" : "EXACT"],
        );
      }
    });
    res.json({ ok: true });
  } catch (error) {
    console.error(error);
    sendWriteError(res, error);
  }
});



// -----------------------------------------------------------------------------
// Printer lifecycle, history, external catalog and bulk import API.
// -----------------------------------------------------------------------------
// Legacy shared-password endpoints are intentionally disabled.
// Staff now authenticate once with their own accounts at /api/auth/login.
for (const legacyPath of [
  "/api/rooms/verify-edit-password",
  "/api/printers/verify-add-password",
  "/api/printers/verify-management-password",
  "/api/map/verify-password",
]) {
  app.post(legacyPath, (_req, res) =>
    res.status(410).json({ error: "Вход по общему паролю отключён. Используйте личную учётную запись." }),
  );
}

app.post("/api/printers", async (req, res) => {
  try {
    const d = req.body || {};
    const inventory = String(d.inventory || "").trim();
    const modelId = Number(d.modelId);
    const roomId = d.roomId ? Number(d.roomId) : null;
    const cartridgeId = d.cartridgeId ? Number(d.cartridgeId) : null;
    if (!inventory) return res.status(400).json({ error: "Укажите инвентарный номер." });
    if (!modelId) return res.status(400).json({ error: "Выберите модель принтера." });
    const id = await inTransaction(async client => {
      if (roomId) {
        const room = await client.query("SELECT printer_placement_allowed FROM rooms WHERE id=$1", [roomId]);
        if (!room.rowCount) throw new Error("Выбранное помещение не найдено.");
        if (Number(room.rows[0].printer_placement_allowed) === 0)
          throw new Error("Установка принтера в этом помещении запрещена.");
      }
      if (cartridgeId) {
        const compatible = await client.query(
          "SELECT 1 FROM compatibility WHERE cartridge_id=$1 AND printer_model_id=$2",
          [cartridgeId, modelId]);
        if (!compatible.rowCount) throw new Error("Этот картридж не отмечен как совместимый с выбранной моделью.");
      }
      const result = await client.query(
        `INSERT INTO printers
         (inventory,serial_number,model_id,room_id,status,cartridge_id,responsible,
          last_refill_date,last_cartridge_change_date,note)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING id`,
        [inventory, String(d.serialNumber || "").trim(), modelId, roomId,
         d.status || "Работает", cartridgeId, String(d.responsible || "").trim(),
         d.lastRefillDate || "", d.lastCartridgeChangeDate || "", String(d.note || "").trim()]);
      const printerId = result.rows[0].id;
      await client.query("INSERT INTO printer_history(printer_id,event_type,details) VALUES ($1,'created','Принтер добавлен')", [printerId]);
      return printerId;
    });
    res.json({ id, roomId });
  } catch (error) { console.error(error); sendWriteError(res, error); }
});

app.put("/api/printers/:id", async (req, res) => {
  try {
    const d = req.body || {}, id = Number(req.params.id);
    const inventory = String(d.inventory || "").trim();
    const modelId = Number(d.modelId);
    const roomId = d.roomId ? Number(d.roomId) : null;
    const cartridgeId = d.cartridgeId ? Number(d.cartridgeId) : null;
    if (!inventory) return res.status(400).json({ error: "Укажите инвентарный номер." });
    if (!modelId) return res.status(400).json({ error: "Выберите модель принтера." });
    await inTransaction(async client => {
      const oldResult = await client.query("SELECT * FROM printers WHERE id=$1 FOR UPDATE", [id]);
      if (!oldResult.rowCount) throw new Error("Принтер не найден.");
      const old = oldResult.rows[0];
      if (roomId && roomId !== Number(old.room_id)) {
        const room = await client.query("SELECT printer_placement_allowed FROM rooms WHERE id=$1", [roomId]);
        if (!room.rowCount) throw new Error("Выбранное помещение не найдено.");
        if (Number(room.rows[0].printer_placement_allowed) === 0)
          throw new Error("Установка принтера в этом помещении запрещена.");
      }
      if (cartridgeId && (cartridgeId !== Number(old.cartridge_id || 0) || modelId !== Number(old.model_id)) ) {
        const c = await client.query("SELECT 1 FROM compatibility WHERE cartridge_id=$1 AND printer_model_id=$2", [cartridgeId, modelId]);
        if (!c.rowCount) throw new Error("Этот картридж не отмечен как совместимый с выбранной моделью.");
      }
      await client.query(
        `UPDATE printers SET inventory=$1,serial_number=$2,model_id=$3,room_id=$4,status=$5,
         cartridge_id=$6,responsible=$7,last_refill_date=$8,last_cartridge_change_date=$9,note=$10,
         updated_at=CURRENT_TIMESTAMP WHERE id=$11`,
        [inventory, String(d.serialNumber || "").trim(), modelId, roomId, d.status || "Работает",
         cartridgeId, String(d.responsible || "").trim(), d.lastRefillDate || "",
         d.lastCartridgeChangeDate || "", String(d.note || "").trim(), id]);
      if (String(old.room_id || "") !== String(roomId || "")) {
        await client.query("INSERT INTO printer_history(printer_id,event_type,details) VALUES ($1,$2,$3)",
          [id, roomId ? "moved" : "unassigned", roomId ? `Перемещён в помещение ${d.roomLabel || roomId}` : "Принтер отвязан от помещения"]);
      }
      if (String(old.last_refill_date || "") !== String(d.lastRefillDate || ""))
        await client.query("INSERT INTO printer_history(printer_id,event_type,details) VALUES ($1,'service','Дата последней заправки обновлена')", [id]);
      if (String(old.last_cartridge_change_date || "") !== String(d.lastCartridgeChangeDate || ""))
        await client.query("INSERT INTO printer_history(printer_id,event_type,details) VALUES ($1,'service','Дата замены картриджа обновлена')", [id]);
    });
    res.json({ ok: true, id, roomId });
  } catch (error) { console.error(error); sendWriteError(res, error); }
});

app.patch("/api/printers/:id/location", async (req, res) => {
  try {
    const id = Number(req.params.id), roomId = req.body?.roomId ? Number(req.body.roomId) : null;
    await inTransaction(async client => {
      const old = await client.query("SELECT room_id FROM printers WHERE id=$1 FOR UPDATE", [id]);
      if (!old.rowCount) throw new Error("Принтер не найден.");
      if (roomId) {
        const room = await client.query("SELECT printer_placement_allowed FROM rooms WHERE id=$1", [roomId]);
        if (!room.rowCount) throw new Error("Выбранное помещение не найдено.");
        if (Number(room.rows[0].printer_placement_allowed) === 0)
          throw new Error("Установка принтера в этом помещении запрещена.");
      }
      if (Number(old.rows[0].room_id || 0) !== Number(roomId || 0)) {
        await client.query("UPDATE printers SET room_id=$1,updated_at=CURRENT_TIMESTAMP WHERE id=$2", [roomId,id]);
        await client.query("INSERT INTO printer_history(printer_id,event_type,details) VALUES ($1,$2,$3)",
          [id, roomId ? "moved" : "unassigned", roomId ? `Перемещён в помещение ${req.body?.roomLabel || roomId}` : "Принтер отвязан от помещения"]);
      }
    });
    res.json({ ok: true });
  } catch (error) { console.error(error); sendWriteError(res, error); }
});

app.delete("/api/printers/:id", async (req, res) => {
  try {
    const result = await pool.query("DELETE FROM printers WHERE id=$1 RETURNING id", [Number(req.params.id)]);
    if (!result.rowCount) return res.status(404).json({ error: "Принтер не найден." });
    res.json({ ok: true });
  } catch (error) { console.error(error); sendWriteError(res, error); }
});

app.get("/api/catalog/external-search", async (req, res) => {
  try {
    const term = String(req.query.q || "").trim();
    if (!term) return res.status(400).json({ error: "Введите производителя или модель для поиска." });
    res.json(await searchExternalCatalog(term, String(req.query.manufacturer || "").trim()));
  } catch (error) { console.error(error); res.status(500).json({ error: "Не удалось выполнить внешний поиск." }); }
});

app.post("/api/catalog/external-preview", async (req, res) => {
  try {
    const d = req.body || {}, manufacturer = String(d.manufacturer || "").trim(), model = String(d.model || "").trim();
    if (!manufacturer || !model) return res.status(400).json({ error: "Укажите производителя и название модели." });
    const found = await pool.query("SELECT id,brand,model,aliases FROM printer_models");
    const norm = (v: unknown) => String(v || "").toLocaleLowerCase("ru-RU").replace(/[\s\-_.]+/g, "");
    const duplicate = found.rows.find(m => norm(m.brand + m.model) === norm(manufacturer + model) ||
      String(m.aliases || "").split(/[\n;,]/).some(a => norm(a) === norm(model))) || null;
    res.json({ duplicate, preview: { ...d, manufacturer, model, receivedAt: new Date().toISOString() }, willOverwrite: false });
  } catch (error) { console.error(error); res.status(500).json({ error: "Не удалось подготовить предварительный просмотр." }); }
});

app.post("/api/catalog/external-save", async (req, res) => {
  try {
    const d = req.body || {}, manufacturer = String(d.manufacturer || "").trim(), model = String(d.model || "").trim();
    const sourceUrl = String(d.sourceUrl || "").trim();
    if (!manufacturer || !model) return res.status(400).json({ error: "Укажите производителя и модель." });
    if (!/^https?:\/\//i.test(sourceUrl)) return res.status(400).json({ error: "Нужна проверяемая ссылка на источник." });
    const result = await inTransaction(async client => {
      if (await modelDuplicate(client, manufacturer, model)) throw new Error("Такая модель уже есть в локальном каталоге.");
      const inserted = await client.query(
        `INSERT INTO printer_models(brand,model,technology,notes,aliases,device_type,color_mode,print_format,source_url,verified_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING id`,
        [manufacturer,model,String(d.technology || "Лазерный"),String(d.notes || ""),
         Array.isArray(d.aliases) ? d.aliases.join("\n") : String(d.aliases || ""),
         String(d.deviceType || ""),String(d.colorMode || ""),String(d.printFormat || ""),
         sourceUrl,String(d.verifiedAt || new Date().toISOString())]);
      await ensureManufacturer(client, manufacturer);
      return inserted.rows[0].id;
    });
    res.json({ id: result });
  } catch (error) { console.error(error); sendWriteError(res, error); }
});

function validateImport(type: string, rows: any[]) {
  const valid: any[] = [], errors: any[] = [], warnings: string[] = [];
  if (!["manufacturers","models","cartridges","compatibility"].includes(type))
    return { type, valid, errors: [{ row: 0, error: "Неизвестный тип каталога." }], warnings };
  rows.forEach((r, i) => {
    const row = i + 1;
    if (!r || typeof r !== "object") { errors.push({ row, error: "Некорректная строка." }); return; }
    if (type === "manufacturers" && !String(r.name || "").trim()) errors.push({ row, error: "Не указано название производителя." });
    else if (type === "models" && (!String(r.manufacturer || "").trim() || !String(r.model || "").trim())) errors.push({ row, error: "Нужны производитель и модель." });
    else if (type === "cartridges" && !String(r.name || r.articleNumber || "").trim()) errors.push({ row, error: "Нужно название или артикул картриджа." });
    else if (type === "compatibility" && (!Number(r.cartridgeId) || !Number(r.printerModelId))) errors.push({ row, error: "Нужны ID картриджа и модели." });
    else valid.push(r);
  });
  return { type, valid, errors, warnings };
}
app.post("/api/catalog/import-preview", (req, res) => {
  const rows = Array.isArray(req.body?.rows) ? req.body.rows : [];
  if (rows.length > 10000) return res.status(400).json({ error: "За один импорт можно проверить не более 10 000 строк." });
  res.json(validateImport(String(req.body?.type || ""), rows));
});
app.post("/api/catalog/import-commit", async (req, res) => {
  try {
    const preview = validateImport(String(req.body?.type || ""), Array.isArray(req.body?.rows) ? req.body.rows : []);
    if (preview.errors.length) return res.status(400).json({ error: "Исправьте ошибки в строках перед импортом.", details: preview.errors });
    const imported = await inTransaction(async client => {
      let count = 0;
      for (const r of preview.valid) {
        if (preview.type === "manufacturers") {
          await client.query("INSERT INTO manufacturers(name,source_url) VALUES ($1,$2) ON CONFLICT DO NOTHING", [String(r.name).trim(),String(r.sourceUrl || "")]);
        } else if (preview.type === "models") {
          await client.query("INSERT INTO manufacturers(name) VALUES ($1) ON CONFLICT DO NOTHING", [String(r.manufacturer).trim()]);
          await client.query(
            `INSERT INTO printer_models(brand,model,aliases,technology,device_type,color_mode,print_format,source_url,verified_at)
             VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) ON CONFLICT (brand,model) DO NOTHING`,
            [String(r.manufacturer).trim(),String(r.model).trim(),Array.isArray(r.aliases)?r.aliases.join("\n"):String(r.aliases||""),
             String(r.technology||""),String(r.deviceType||""),String(r.colorMode||""),String(r.printFormat||""),String(r.sourceUrl||""),String(r.verifiedAt||"")]);
        } else if (preview.type === "cartridges") {
          const manufacturer = String(r.manufacturer || "").trim(), name = String(r.name || r.articleNumber || "").trim();
          if (manufacturer) await client.query("INSERT INTO manufacturers(name) VALUES ($1) ON CONFLICT DO NOTHING", [manufacturer]);
          await client.query(
            `INSERT INTO cartridges(brand,model,color,name,article_number,manufacturer,cartridge_type,yield_pages,source_url,verified_at,compatibility_source)
             VALUES ($1,$2,$3,$2,$4,$1,$5,$6,$7,$8,$9) ON CONFLICT DO NOTHING`,
            [manufacturer,name,String(r.color||""),String(r.articleNumber||""),String(r.type||""),Number(r.yieldPages)||null,
             String(r.sourceUrl||""),String(r.verifiedAt||""),String(r.compatibilitySource||"")]);
        } else if (preview.type === "compatibility") {
          await client.query(
            `INSERT INTO compatibility(cartridge_id,printer_model_id,kind,compatibility_source)
             VALUES ($1,$2,$3,$4) ON CONFLICT (cartridge_id,printer_model_id) DO NOTHING`,
            [Number(r.cartridgeId),Number(r.printerModelId),r.type === "ALTERNATIVE" ? "ALTERNATIVE" : "EXACT",String(r.compatibilitySource||r.sourceUrl||"")]);
        }
        count++;
      }
      return count;
    });
    res.json({ imported, warnings: preview.warnings });
  } catch (error) { console.error(error); sendWriteError(res, error); }
});


export default app;

// Local development runs this file directly. Vercel imports the Express app
// through the root index.ts entrypoint and manages the serverless lifecycle.
if (process.env.VERCEL !== "1") {
  const port = Number(process.env.PORT || process.env.PG_API_PORT || 3002);
  app.listen(port, "0.0.0.0", () => {
    console.log(`NGPK PostgreSQL API: http://localhost:${port}`);
  });
}
