import "dotenv/config";

const base = (process.env.PG_API_TEST_URL || "http://localhost:3002").replace(/\/$/, "");
const editPassword = process.env.EDIT_PASSWORD || "";
const adminPassword = process.env.ADMIN_PASSWORD || "";
const checks: string[] = [];
const created: { modelId?: number; cartridgeId?: number; printerId?: number } = {};
let compatibilityCreated = false;
let editorCookie = "";
let ownerCookie = "";
const stamp = Date.now().toString(36);
const modelName = `NGPK_TEST_${stamp}`;
const cartridgeName = `NGPK_TEST_CARTRIDGE_${stamp}`;
const inventory = `NGPK-TEST-${stamp}`;

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message);
}
async function request(path: string, options: RequestInit = {}, cookie = "") {
  const headers = new Headers(options.headers || {});
  if (options.body && !headers.has("Content-Type")) headers.set("Content-Type", "application/json");
  if (cookie) headers.set("Cookie", cookie);
  const response = await fetch(`${base}/api${path}`, { ...options, headers });
  const raw = await response.text();
  let body: any = {};
  try { body = raw ? JSON.parse(raw) : {}; } catch { body = raw; }
  return { response, body };
}
async function expectStatus(path: string, method: string, payload: any, status: number, cookie = "") {
  const { response, body } = await request(path, {
    method,
    body: payload === undefined ? undefined : JSON.stringify(payload),
  }, cookie);
  assert(response.status === status,
    `${method} ${path}: ожидался HTTP ${status}, получен ${response.status}: ${JSON.stringify(body)}`);
  return body;
}
async function check(name: string, fn: () => Promise<void>) {
  await fn();
  checks.push(name);
  console.log(`PASS ${name}`);
}
async function authenticate(path: string, password: string, displayName: string) {
  const { response, body } = await request(path, {
    method: "POST", body: JSON.stringify({ password, displayName }),
  });
  assert(response.ok && body.ok, `Авторизация ${path} не прошла: HTTP ${response.status} ${JSON.stringify(body)}`);
  const setCookie = response.headers.get("set-cookie") || "";
  const match = setCookie.match(/ngpk_session=([^;]+)/);
  assert(match, `Сервер не выдал cookie ngpk_session после ${path}`);
  return `ngpk_session=${match[1]}`;
}

try {
  assert(editPassword && adminPassword,
    "Для полного теста задайте EDIT_PASSWORD и ADMIN_PASSWORD в .env. Значения паролей не выводятся.");
  await check("health / Neon", async () => {
    const { response, body } = await request("/health");
    assert(response.ok && body.ok && body.database === "neondb",
      `Ожидалась база neondb: HTTP ${response.status} ${JSON.stringify(body)}`);
  });
  await check("login requires a display name", async () => {
    await expectStatus("/rooms/verify-edit-password", "POST", {
      password: editPassword,
    }, 400);
  });

  await check("editor and owner authentication", async () => {
    editorCookie = await authenticate("/rooms/verify-edit-password", editPassword, "NGPK Test Editor");
    ownerCookie = await authenticate("/printers/verify-management-password", adminPassword, "NGPK Test Owner");
  });
  await check("editor cannot perform owner-only printer management", async () => {
    await expectStatus("/printers/999999999", "PUT", {
      inventory: "NGPK-AUTH-CHECK", modelId: 1, status: "Работает",
    }, 403, editorCookie);
  });

  await check("editor cannot read owner activity journal", async () => {
    await expectStatus("/admin/activity?limit=10", "GET", undefined, 403, editorCookie);
  });

  await check("owner can read activity journal", async () => {
    const { response, body } = await request("/admin/activity?limit=20", {}, ownerCookie);
    assert(response.ok && Array.isArray(body.items),
      `Журнал недоступен владельцу: HTTP ${response.status} ${JSON.stringify(body)}`);
    assert(body.items.some((item: any) => item.actor_name === "NGPK Test Owner" && item.action === "login"),
      "В журнале отсутствует событие входа владельца.");
  });

  await check("editor cannot restore room names and numbers", async () => {
    await expectStatus("/admin/restore-room-labels", "POST", {}, 403, editorCookie);
  });

  const bootstrap = await request("/bootstrap");
  assert(bootstrap.response.ok, `bootstrap: HTTP ${bootstrap.response.status}`);
  const models: any[] = bootstrap.body.models || [];
  const cartridges: any[] = bootstrap.body.cartridges || [];
  const rooms: any[] = bootstrap.body.rooms || [];
  const existingBrand = String(models.find(x => x.brand)?.brand || "HP");
  const existingManufacturer = String(cartridges.find(x => x.manufacturer)?.manufacturer || existingBrand);
  const allowedRoom = rooms.find(x => Number(x.printer_placement_allowed) === 1);
  assert(models.length > 0, "В каталоге нет модели для проверки связей.");
  assert(allowedRoom, "Не найдено помещение, в котором разрешено размещение принтера.");

  await check("model create, update and delete", async () => {
    const createdModel = await request("/models", {
      method: "POST",
      body: JSON.stringify({
        brand: existingBrand, model: modelName, technology: "Лазерный",
        notes: "Автоматический интеграционный тест NGPK CRM",
        aliases: [], deviceType: "Принтер", colorMode: "Монохромный", printFormat: "A4",
      }),
    }, editorCookie);
    assert(createdModel.response.ok && createdModel.body.id,
      `Создание модели: HTTP ${createdModel.response.status} ${JSON.stringify(createdModel.body)}`);
    created.modelId = Number(createdModel.body.id);
    const updated = await request(`/models/${created.modelId}`, {
      method: "PUT",
      body: JSON.stringify({
        brand: existingBrand, model: `${modelName}_UPDATED`, technology: "Лазерный",
        notes: "Проверка обновления", aliases: [], deviceType: "Принтер",
        colorMode: "Монохромный", printFormat: "A4",
      }),
    }, editorCookie);
    assert(updated.response.ok, `Обновление модели: HTTP ${updated.response.status} ${JSON.stringify(updated.body)}`);
    const log = await request("/admin/activity?limit=50", {}, ownerCookie);
    assert(log.response.ok && log.body.items.some((item: any) =>
      item.actor_name === "NGPK Test Editor" && item.entity_type === "model" && item.action === "create"),
      "В журнале не найдено создание тестовой модели от имени редактора.");
  });

  await check("cartridge create and update", async () => {
    const result = await request("/catalog/cartridges", {
      method: "POST",
      body: JSON.stringify({
        name: cartridgeName, manufacturer: existingManufacturer, color: "Чёрный",
        articleNumber: `TEST-${stamp}`, notes: "Автоматический интеграционный тест",
        type: "Тонер-картридж", yieldPages: 1000,
      }),
    }, editorCookie);
    assert(result.response.ok && result.body.id,
      `Создание картриджа: HTTP ${result.response.status} ${JSON.stringify(result.body)}`);
    created.cartridgeId = Number(result.body.id);
    const updated = await request(`/catalog/cartridges/${created.cartridgeId}`, {
      method: "PUT",
      body: JSON.stringify({
        name: `${cartridgeName}_UPDATED`, manufacturer: existingManufacturer,
        color: "Чёрный", articleNumber: `TEST-${stamp}`, notes: "Обновлено тестом",
        type: "Тонер-картридж", yieldPages: 1200,
      }),
    }, editorCookie);
    assert(updated.response.ok, `Обновление картриджа: HTTP ${updated.response.status} ${JSON.stringify(updated.body)}`);
  });

  await check("compatibility create and delete", async () => {
    const result = await request("/catalog/compatibility", {
      method: "POST",
      body: JSON.stringify({
        cartridgeId: created.cartridgeId, printerModelId: created.modelId,
        type: "EXACT", notes: "NGPK automated test",
      }),
    }, editorCookie);
    assert(result.response.ok, `Создание совместимости: HTTP ${result.response.status} ${JSON.stringify(result.body)}`);
    compatibilityCreated = true;
    const deleted = await request(`/catalog/compatibility/${created.cartridgeId}/${created.modelId}`,
      { method: "DELETE" }, editorCookie);
    assert(deleted.response.ok, `Удаление совместимости: HTTP ${deleted.response.status}`);
    compatibilityCreated = false;
  });

  await check("printer create, editor restriction, owner update, move, history and delete", async () => {
    const result = await request("/printers", {
      method: "POST",
      body: JSON.stringify({
        inventory, modelId: created.modelId, roomId: null, status: "Работает",
        serialNumber: `SERIAL-${stamp}`, responsible: "NGPK test",
        note: "Временная запись автоматического теста",
      }),
    }, editorCookie);
    assert(result.response.ok && result.body.id,
      `Создание принтера: HTTP ${result.response.status} ${JSON.stringify(result.body)}`);
    created.printerId = Number(result.body.id);

    await expectStatus(`/printers/${created.printerId}`, "PUT", {
      inventory, modelId: created.modelId, status: "Работает", roomId: null,
    }, 403, editorCookie);

    const updated = await request(`/printers/${created.printerId}`, {
      method: "PUT",
      body: JSON.stringify({
        inventory, modelId: created.modelId, status: "Работает",
        roomId: null, serialNumber: `SERIAL-${stamp}`, responsible: "NGPK test updated",
        note: "Проверка обновления",
      }),
    }, ownerCookie);
    assert(updated.response.ok, `Обновление принтера: HTTP ${updated.response.status} ${JSON.stringify(updated.body)}`);

    const moved = await request(`/printers/${created.printerId}/location`, {
      method: "PATCH",
      body: JSON.stringify({ roomId: Number(allowedRoom.id), roomLabel: "NGPK TEST" }),
    }, editorCookie);
    assert(moved.response.ok, `Перемещение принтера: HTTP ${moved.response.status} ${JSON.stringify(moved.body)}`);
    const moveLog = await request("/admin/activity?limit=100", {}, ownerCookie);
    const moveEvent = moveLog.body.items?.find((item: any) =>
      item.actor_name === "NGPK Test Editor" &&
      item.entity_type === "printer" &&
      item.action === "move" &&
      String(item.entity_id) === String(created.printerId),
    );
    assert(moveLog.response.ok && moveEvent?.summary?.includes("Корпус"),
      "Запись о перемещении принтера не содержит корпус и помещение назначения.");

    const history = await request(`/printers/${created.printerId}/history`);
    assert(history.response.ok && Array.isArray(history.body) && history.body.length >= 2,
      `История принтера не сформирована: HTTP ${history.response.status} ${JSON.stringify(history.body)}`);

    const deleted = await request(`/printers/${created.printerId}`, { method: "DELETE" }, ownerCookie);
    assert(deleted.response.ok, `Удаление принтера: HTTP ${deleted.response.status} ${JSON.stringify(deleted.body)}`);
    created.printerId = undefined;
  });

  await check("test records cleanup", async () => {
    if (created.printerId) {
      await expectStatus(`/printers/${created.printerId}`, "DELETE", undefined, 200, ownerCookie);
      created.printerId = undefined;
    }
    if (compatibilityCreated && created.cartridgeId && created.modelId) {
      await expectStatus(`/catalog/compatibility/${created.cartridgeId}/${created.modelId}`, "DELETE", undefined, 200, editorCookie);
      compatibilityCreated = false;
    }
    if (created.cartridgeId) {
      await expectStatus(`/catalog/cartridges/${created.cartridgeId}`, "DELETE", undefined, 200, editorCookie);
      created.cartridgeId = undefined;
    }
    if (created.modelId) {
      await expectStatus(`/models/${created.modelId}`, "DELETE", undefined, 200, editorCookie);
      created.modelId = undefined;
    }
  });

  console.log(`\n${checks.length} passed, 0 errors. Проверены авторизация, роли, CRUD моделей/картриджей/принтеров, совместимость, история и очистка тестовых записей.`);
} catch (error) {
  console.error("\nFAIL", error instanceof Error ? error.message : error);
  console.error("Скрипт попытается удалить созданные тестовые записи.");
  try {
    if (created.printerId && ownerCookie)
      await request(`/printers/${created.printerId}`, { method: "DELETE" }, ownerCookie);
    if (compatibilityCreated && created.cartridgeId && created.modelId && editorCookie)
      await request(`/catalog/compatibility/${created.cartridgeId}/${created.modelId}`, { method: "DELETE" }, editorCookie);
    if (created.cartridgeId && editorCookie)
      await request(`/catalog/cartridges/${created.cartridgeId}`, { method: "DELETE" }, editorCookie);
    if (created.modelId && editorCookie)
      await request(`/models/${created.modelId}`, { method: "DELETE" }, editorCookie);
  } catch (cleanupError) {
    console.error("CLEANUP WARNING", cleanupError);
  }
  process.exitCode = 1;
}
