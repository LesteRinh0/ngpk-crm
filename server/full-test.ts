
import { pool } from "./database.ts";

type TestResult = {
  name: string;
  ok: boolean;
  details?: string;
};

const results: TestResult[] = [];

function pass(name: string, details?: string) {
  results.push({ name, ok: true, details });
  console.log(`PASS  ${name}${details ? ` — ${details}` : ""}`);
}

function fail(name: string, error: unknown) {
  results.push({
    name,
    ok: false,
    details: error instanceof Error ? error.message : String(error),
  });
  console.log(`FAIL  ${name} — ${String(error)}`);
}

async function test(
  name: string,
  action: () => Promise<string | void>,
) {
  try {
    const details = await action();
    pass(name, details || undefined);
  } catch (error) {
    fail(name, error);
    throw error;
  }
}

async function main() {
  let transactionStarted = false;

  console.log("\n=== NGPK CRM: FULL DATABASE TEST ===\n");

  try {
    await test("Подключение к Neon", async () => {
      const result = await pool.query(
        "SELECT current_database() AS name",
      );
      return `База: ${result.rows[0].name}`;
    });

    await test("Загрузка основных таблиц", async () => {
      const result = await pool.query(`
        SELECT
          (SELECT COUNT(*) FROM buildings) AS buildings,
          (SELECT COUNT(*) FROM floors) AS floors,
          (SELECT COUNT(*) FROM rooms) AS rooms,
          (SELECT COUNT(*) FROM printer_models) AS models,
          (SELECT COUNT(*) FROM cartridges) AS cartridges,
          (SELECT COUNT(*) FROM compatibility) AS compatibility,
          (SELECT COUNT(*) FROM printers) AS printers
      `);

      const row = result.rows[0];

      if (
        Number(row.buildings) !== 2 ||
        Number(row.floors) !== 8 ||
        Number(row.rooms) !== 205 ||
        Number(row.models) !== 3451 ||
        Number(row.cartridges) !== 675 ||
        Number(row.compatibility) !== 2714 ||
        Number(row.printers) !== 1
      ) {
        throw new Error(JSON.stringify(row));
      }

      return "Количество записей совпадает с ожидаемым";
    });

    const client = await pool.connect();

    try {
      await client.query("BEGIN");
      transactionStarted = true;

      await test("Чтение тестового помещения", async () => {
        const result = await client.query(
          "SELECT id, name, display_number, printer_placement_allowed FROM rooms WHERE id = 1",
        );

        if (result.rowCount !== 1) {
          throw new Error("Помещение id=1 не найдено");
        }

        return "Помещение найдено";
      });

      await test("Временное изменение помещения", async () => {
        const result = await client.query(
          `UPDATE rooms
           SET name = $1, display_number = $2
           WHERE id = 1
           RETURNING name, display_number`,
          ["NGPK TEST", "TEST-ROOM"],
        );

        if (
          result.rows[0].name !== "NGPK TEST" ||
          result.rows[0].display_number !== "TEST-ROOM"
        ) {
          throw new Error("Изменения не сохранились");
        }

        return "Изменение выполнено внутри транзакции";
      });

      await test("Временное изменение разрешения", async () => {
        const result = await client.query(
          `UPDATE rooms
           SET printer_placement_allowed = 0
           WHERE id = 1
           RETURNING printer_placement_allowed`,
        );

        if (Number(result.rows[0].printer_placement_allowed) !== 0) {
          throw new Error("Разрешение не изменилось");
        }

        return "Разрешение изменено";
      });

      await test("Добавление тестового принтера", async () => {
        const model = await client.query(
          "SELECT id FROM printer_models ORDER BY id LIMIT 1",
        );

        if (!model.rowCount) {
          throw new Error("Нет моделей принтеров");
        }

        const result = await client.query(
          `INSERT INTO printers
            (inventory, serial_number, model_id, room_id, status)
           VALUES ($1, $2, $3, NULL, $4)
           RETURNING id`,
          [
            "NGPK-TEST-" + Date.now(),
            "TEST-SERIAL",
            model.rows[0].id,
            "Тест",
          ],
        );

        const printerId = result.rows[0].id;

        await client.query(
          `INSERT INTO printer_history
            (printer_id, event_type, details)
           VALUES ($1, $2, $3)`,
          [printerId, "created", "Тестовая запись"],
        );

        return `Создан тестовый принтер id=${printerId}`;
      });

      await test("Проверка внешних ключей", async () => {
        const result = await client.query(`
          SELECT COUNT(*)::int AS total
          FROM pg_constraint
          WHERE contype = 'f'
            AND connamespace = 'public'::regnamespace
        `);

        if (result.rows[0].total < 1) {
          throw new Error("Внешние ключи не найдены");
        }

        return `Внешних ключей: ${result.rows[0].total}`;
      });

    } finally {
      if (transactionStarted) {
        await client.query("ROLLBACK");
        transactionStarted = false;
        console.log("\nROLLBACK — тестовые изменения отменены.");
      }

      client.release();
    }

    await test("Проверка восстановления исходных данных", async () => {
      const result = await pool.query(`
        SELECT name, display_number, printer_placement_allowed
        FROM rooms
        WHERE id = 1
      `);

      const room = result.rows[0];

      if (
        room.name === "NGPK TEST" ||
        room.display_number === "TEST-ROOM" ||
        Number(room.printer_placement_allowed) === 0
      ) {
        throw new Error("Обнаружены тестовые изменения");
      }

      return "Тестовые изменения отсутствуют";
    });

  } catch {
    console.log("\nТестирование остановлено из-за ошибки.");
  } finally {
    if (transactionStarted) {
      console.log("ВНИМАНИЕ: транзакция не была штатно завершена.");
    }

    await pool.end();
  }

  console.log("\n=== ИТОГ ===");

  const passed = results.filter((item) => item.ok).length;
  const failed = results.length - passed;

  console.log(`Успешно: ${passed}`);
  console.log(`Ошибок: ${failed}`);

  if (failed > 0) {
    process.exitCode = 1;
  }
}

main().catch((error) => {
  console.error("Критическая ошибка:", error);
  process.exitCode = 1;
});
