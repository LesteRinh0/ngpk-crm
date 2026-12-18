import "dotenv/config";

const base = process.env.PG_API_TEST_URL || "http://localhost:3002";
const checks: string[] = [];
async function get(path: string) {
  const r = await fetch(`${base}/api${path}`);
  const body = await r.json();
  if (!r.ok) throw new Error(`${path}: HTTP ${r.status} ${JSON.stringify(body)}`);
  return body;
}
async function check(name: string, fn: () => Promise<void>) {
  await fn(); checks.push(name); console.log(`PASS ${name}`);
}
await check("health / Neon", async () => {
  const h = await get("/health");
  if (!h.ok || h.database !== "neondb") throw new Error("API не подключён к ожидаемой базе neondb");
});
await check("bootstrap collections", async () => {
  const b = await get("/bootstrap");
  for (const k of ["buildings","floors","sections","plans","transitions","rooms","models","cartridges","compatibility","printers","printerHistory"])
    if (!Array.isArray(b[k])) throw new Error(`bootstrap.${k} не массив`);
});
await check("catalog reads", async () => {
  const [m,c,man] = await Promise.all([get("/catalog/models"),get("/catalog/cartridges"),get("/catalog/manufacturers")]);
  if (!Array.isArray(m)||!Array.isArray(c)||!Array.isArray(man)) throw new Error("Некорректный ответ каталога");
});
await check("unauthenticated write blocked", async () => {
  const r = await fetch(`${base}/api/models`, {method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({brand:"TEST",model:"TEST"})});
  if (r.status !== 401) throw new Error(`Ожидался HTTP 401, получен ${r.status}`);
});
console.log(`\n${checks.length} passed, 0 errors. Проверены чтение и защита записи; операции записи требуют авторизованного теста.`);
