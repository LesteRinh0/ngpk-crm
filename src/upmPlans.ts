import type { FloorPlan, PlanRoom } from "./plans/types";
const labels1 = [
  "Склад",
  "Склад",
  "Учебный класс",
  "Склад",
  "Склад",
  "Склад",
  "Туалет",
  "Кабинет вводного инструктажа",
  "Сварочная мастерская",
  "Склад",
  "Механический цех",
  "Препараторская",
  "Облицовочная и каменная мастерская",
  "Гардероб",
  "Зав. мастерских",
  "Гардероб",
  "Слесарная мастерская",
  "",
];
const labels2 = [
  "Музей",
  "Процессы и аппараты",
  "Кабинет №29а",
  "Музей",
  "Препараторская",
  "Спец. дисциплины",
  "Культ. организатор",
  "Переход",
  "Спец. дисциплины",
  "Подсобное помещение",
  "Препараторская",
  "Химия",
  "Лаборатория",
  "Бытовка",
  "Спец. дисциплины",
  "Препараторская",
  "Спец. дисциплины",
  "Препараторская",
  "Спец. дисциплины",
  "Препараторская",
  "Подсобное помещение",
  "Препараторская",
  "Спец. дисциплины",
];
const room = (
  f: number,
  n: number,
  name: string,
  x: number,
  y: number,
  w: number,
  h: number,
  side: "north" | "south",
  d?: string,
  displayNumber?: string,
): PlanRoom => ({
  key: `upm-f${f}-${n}`,
  number: n,
  name,
  x,
  y,
  w,
  h,
  side,
  door: 0.5,
  ...(d ? { d } : {}),
  ...(displayNumber?.trim() ? { displayNumber: displayNumber.trim() } : {}),
});
// Hand-traced from the two supplied evacuation-plan photographs. Walls follow the photographed room boundaries; stair cores are separate architectural shapes.
const one: FloorPlan = {
  id: "corpus-1-upm-floor-1",
  floor: 1,
  title: "Первый этаж · УПМ",
  width: 1600,
  height: 760,
  buildingId: 1,
  sectionId: "upm",
  corridor: { x: 70, y: 322, w: 1460, h: 106 },
  cores: [
    { x: 606, y: 108, w: 86, h: 214, kind: "stairs" },
    { x: 923, y: 108, w: 82, h: 214, kind: "stairs" },
  ],
  rooms: [
    room(
      1,
      1,
      labels1[0],
      72,
      110,
      174,
      212,
      "north",
      "M72 110H246V236H220V282H176V322H72Z",
    ),
    room(1, 2, labels1[1], 246, 110, 76, 212, "north"),
    room(1, 3, labels1[2], 322, 110, 142, 212, "north"),
    room(1, 4, labels1[3], 464, 110, 74, 212, "north"),
    room(1, 5, labels1[4], 538, 110, 68, 212, "north"),
    room(1, 6, labels1[5], 692, 110, 125, 212, "north"),
    room(1, 7, labels1[6], 817, 110, 106, 212, "north"),
    room(1, 8, labels1[7], 1005, 110, 95, 212, "north"),
    room(1, 9, labels1[8], 1100, 110, 132, 212, "north"),
    room(1, 10, labels1[9], 1232, 110, 108, 212, "north"),
    room(1, 11, labels1[10], 1340, 110, 190, 212, "north"),
    room(
      1,
      12,
      labels1[11],
      72,
      428,
      178,
      210,
      "south",
      "M72 428H250V488H218V544H250V638H72Z",
    ),
    room(1, 13, labels1[12], 250, 428, 420, 210, "south"),
    room(1, 14, labels1[13], 850, 428, 98, 210, "south"),
    room(1, 15, labels1[14], 948, 428, 78, 210, "south"),
    room(1, 16, labels1[15], 1026, 428, 82, 210, "south"),
    room(1, 17, labels1[16], 1108, 428, 96, 210, "south"),
    room(1, 18, labels1[17], 1204, 428, 326, 210, "south"),
  ],
};
const twoBase: FloorPlan = {
  id: "corpus-1-upm-floor-2",
  floor: 2,
  title: "Второй этаж · УПМ",
  width: 1600,
  height: 760,
  buildingId: 1,
  sectionId: "upm",
  corridor: { x: 54, y: 342, w: 1490, h: 112 },
  cores: [
    { x: 720, y: 110, w: 94, h: 224, kind: "stairs" },
    { x: 1128, y: 110, w: 94, h: 224, kind: "stairs" },
    { x: 306, y: 454, w: 70, h: 202, kind: "stairs" },
    { x: 1090, y: 454, w: 70, h: 202, kind: "stairs" },
  ],
  rooms: [
    room(2, 1, labels2[0], 58, 112, 92, 218, "north"),
    room(2, 2, labels2[1], 150, 112, 120, 218, "north"),
    room(2, 3, labels2[2], 270, 112, 118, 218, "north"),
    room(2, 4, labels2[3], 388, 112, 102, 218, "north"),
    room(2, 5, labels2[4], 490, 112, 90, 218, "north"),
    room(2, 6, labels2[5], 580, 112, 140, 218, "north"),
    room(2, 7, labels2[6], 814, 112, 130, 218, "north"),
    room(2, 8, labels2[7], 944, 112, 102, 218, "north"),
    room(2, 9, labels2[8], 1046, 112, 82, 218, "north"),
    room(2, 10, labels2[9], 1222, 112, 82, 218, "north"),
    room(2, 11, labels2[10], 1304, 112, 78, 218, "north"),
    room(2, 12, labels2[11], 1382, 112, 160, 218, "north"),
    room(2, 13, labels2[12], 58, 454, 130, 202, "south"),
    room(2, 14, labels2[13], 188, 454, 118, 202, "south"),
    room(2, 15, labels2[14], 376, 454, 158, 202, "south"),
    room(2, 16, labels2[15], 534, 454, 88, 202, "south"),
    room(2, 17, labels2[16], 622, 454, 130, 202, "south"),
    room(2, 18, labels2[17], 752, 454, 104, 202, "south"),
    room(2, 19, labels2[18], 856, 454, 126, 202, "south"),
    room(2, 20, labels2[19], 982, 454, 108, 202, "south"),
    room(2, 21, labels2[20], 1160, 454, 132, 202, "south"),
    room(2, 22, labels2[21], 1292, 454, 104, 202, "south"),
    room(2, 23, labels2[22], 1396, 454, 146, 202, "south"),
  ],
};

// Масштабирует геометрию второго этажа УПМ целиком относительно
// центра координатной области. Стабильные ключи помещений, номера,
// названия и door offsets не меняются.
function scaleFloorPlanGeometry(
  plan: FloorPlan,
  factor: number,
): FloorPlan {
  const centerX = plan.width / 2;
  const centerY = plan.height / 2;

  const scaleRect = <T extends { x: number; y: number; w: number; h: number }>(
    item: T,
  ): T => ({
    ...item,
    x: centerX + (item.x - centerX) * factor,
    y: centerY + (item.y - centerY) * factor,
    w: item.w * factor,
    h: item.h * factor,
  });

  return {
    ...plan,
    rooms: plan.rooms.map((item) => scaleRect(item)),
    cores: plan.cores.map((item) => scaleRect(item)),
    ...(plan.corridor
      ? { corridor: scaleRect(plan.corridor) }
      : {}),
  };
}

// Уменьшаем весь план второго этажа на 4% относительно центра.
// Это сохраняет взаимное расположение кабинетов, лестниц и коридора,
// но добавляет отступ внутри рамки SVG (62..1538 × 92..650).
// В этом плане нет индивидуальных SVG path-контуров, поэтому масштабируются
// все его геометрические примитивы без потери формы.
const two: FloorPlan = scaleFloorPlanGeometry(twoBase, 0.96);

export const upmFloorPlans: Record<number, FloorPlan> = { 1: one, 2: two };
