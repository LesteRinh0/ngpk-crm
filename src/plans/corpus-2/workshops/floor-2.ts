import type { FloorPlan, PlanRoom } from "../../types";

// Корпус №2 — Мастерские — 2 этаж.
// number/key остаются внутренними стабильными идентификаторами.
// displayNumber — реальный номер, который будет показан пользователю.
const room = (
  number: number,
  name: string,
  x: number,
  y: number,
  w: number,
  h: number,
  side: "north" | "south",
  door = 0.5,
  d?: string,
  displayNumber?: string,
): PlanRoom => ({
  key: `workshops-b2-f2-${String(number).padStart(2, "0")}`,
  number,
  name,
  x,
  y,
  w,
  h,
  side,
  door,
  ...(d ? { d } : {}),
  ...(displayNumber?.trim() ? { displayNumber: displayNumber.trim() } : {}),
});

export const workshopsFloor2Plan: FloorPlan = {
  id: "corpus-2-workshops-floor-2",
  buildingId: 2,
  sectionId: "workshops",
  floor: 2,
  title: "Второй этаж · Мастерские",
  width: 1600,
  height: 760,
  corridor: { x: 70, y: 316, w: 1460, h: 104 },
  cores: [
    { x: 504, y: 108, w: 76, h: 208, kind: "stairs" },
    { x: 1000, y: 108, w: 78, h: 208, kind: "stairs" },
  ],
  rooms: [
    room(1, "Препараторская", 70, 108, 82, 208, "north", 0.55),
    room(2, "Лаборатория КИПиА", 152, 108, 276, 208, "north", 0.78),
    room(3, "Подсобное помещение", 428, 108, 76, 208, "north", 0.5),
    room(4, "Кабинет биологии", 580, 108, 210, 208, "north", 0.22),
    room(5, "Препараторская", 790, 108, 72, 208, "north", 0.55),
    room(6, "Кабинет иностранного языка", 862, 108, 138, 208, "north", 0.72),
    room(7, "Русский язык и лит-ра", 1078, 108, 222, 208, "north", 0.72),
    room(
      8,
      "Кабинет мастеров",
      1300,
      108,
      230,
      208,
      "north",
      0.72,
      "M1300 108H1530V316H1300Z",
    ),
    room(18, "Препараторская", 70, 420, 86, 218, "south", 0.5),
    room(17, "Хим. лаборатория", 156, 420, 348, 218, "south", 0.55),
    room(15, "Склад", 504, 420, 76, 94, "south", 0.5),
    room(16, "Весов.", 504, 514, 76, 124, "south", 0.5),
    room(14, "Препараторская", 580, 420, 80, 218, "south", 0.5),
    room(13, "Кабинет химии", 660, 420, 200, 218, "south", 0.55),
    room(12, "Кабинет истории", 860, 420, 218, 218, "south", 0.5),
    room(11, "Препараторская", 1078, 420, 72, 218, "south", 0.5),
    room(
      10,
      "Кабинет спецдисциплин повара-кондитеры",
      1150,
      420,
      210,
      218,
      "south",
      0.5,
    ),
    room(9, "Кабинет иностранного языка", 1360, 420, 170, 218, "south", 0.5),
  ],
};

export default workshopsFloor2Plan;
