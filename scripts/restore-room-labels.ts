import "dotenv/config";
import { pool } from "../server/database.ts";
import { floorPlanRegistry } from "../src/plans/registry.ts";

type ExpectedRoom = {
  key: string;
  name: string;
  displayNumber: string | null;
};

const apply = process.argv.includes("--apply");
const expectedByKey = new Map<string, ExpectedRoom>();

for (const entry of floorPlanRegistry) {
  for (const room of entry.plan?.rooms ?? []) {
    const key = String(room.key || "").trim();
    if (!key) continue;

    const expected: ExpectedRoom = {
      key,
      name: String(room.name ?? ""),
      displayNumber: room.displayNumber?.trim() || null,
    };

    const previous = expectedByKey.get(key);
    if (
      previous &&
      (previous.name !== expected.name ||
        previous.displayNumber !== expected.displayNumber)
    ) {
      throw new Error(`Конфликт исходных подписей для map_key=${key}`);
    }

    expectedByKey.set(key, expected);
  }
}

if (expectedByKey.size === 0) {
  throw new Error("Не удалось получить исходные помещения из планов этажей.");
}

const client = await pool.connect();

try {
  const keys = [...expectedByKey.keys()];
  const result = await client.query(
    `SELECT id, map_key, name, display_number
       FROM rooms
      WHERE map_key = ANY($1::text[])
      ORDER BY id`,
    [keys],
  );

  const actualByKey = new Map(
    result.rows.map((row) => [String(row.map_key), row]),
  );

  const changes = [...expectedByKey.values()].flatMap((expected) => {
    const actual = actualByKey.get(expected.key);
    if (!actual) return [];
    const currentDisplay = actual.display_number == null
      ? null
      : String(actual.display_number);
    if (
      String(actual.name ?? "") === expected.name &&
      currentDisplay === expected.displayNumber
    ) return [];
    return [{
      id: actual.id,
      key: expected.key,
      currentName: String(actual.name ?? ""),
      expectedName: expected.name,
      currentNumber: currentDisplay ?? String(actual.id),
      expectedNumber: expected.displayNumber ?? "(номер из плана)",
    }];
  });

  const missing = keys.filter((key) => !actualByKey.has(key));

  console.log("Исходных помещений в планах:", expectedByKey.size);
  console.log("Найдено в Neon по map_key:", result.rowCount);
  console.log("Не найдено в Neon:", missing.length);
  console.log("Требуют восстановления:", changes.length);

  if (changes.length) {
    console.log("\nПервые отличающиеся записи:");
    for (const item of changes.slice(0, 40)) {
      console.log(
        `#${item.id} [${item.key}] ` +
        `"${item.currentName}" → "${item.expectedName}"; ` +
        `номер: "${item.currentNumber}" → "${item.expectedNumber}"`,
      );
    }
    if (changes.length > 40) {
      console.log(`…и ещё ${changes.length - 40} записей.`);
    }
  }

  if (!apply) {
    console.log(
      "\nРЕЖИМ ПРОВЕРКИ: база не изменялась. " +
      "Для восстановления после проверки запустите команду с --apply.",
    );
    process.exitCode = missing.length ? 2 : 0;
  } else {
    if (missing.length) {
      throw new Error(
        `Найдено ${missing.length} ключей планов без соответствия в rooms. ` +
        "Восстановление отменено, чтобы не применять неполный набор.",
      );
    }

    await client.query("BEGIN");
    try {
      const stamp = new Date().toISOString().replace(/[-:TZ.]/g, "").slice(0, 14);
      const backupTable = `rooms_labels_backup_${stamp}`;
      await client.query(
        `CREATE TABLE "${backupTable}" AS
         SELECT * FROM rooms`,
      );

      let updated = 0;
      for (const item of expectedByKey.values()) {
        const update = await client.query(
          `UPDATE rooms
              SET name = $1,
                  display_number = $2
            WHERE map_key = $3
              AND (name IS DISTINCT FROM $1
                OR display_number IS DISTINCT FROM $2)`,
          [item.name, item.displayNumber, item.key],
        );
        updated += update.rowCount ?? 0;
      }

      await client.query("COMMIT");
      console.log("\nВОССТАНОВЛЕНИЕ ЗАВЕРШЕНО.");
      console.log("Обновлено помещений:", updated);
      console.log("Резервная таблица:", backupTable);
      console.log(
        "Остальные поля rooms, принтеры, их расположение и история не изменялись.",
      );
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    }
  }
} finally {
  client.release();
  await pool.end();
}
