import type { FloorPlan, PlanRoom } from "../../types";

// Корпус №2 — Мастерские — 1 этаж.
// number/key остаются внутренними стабильными идентификаторами.
// displayNumber — реальный номер, который будет показан пользователю.
const room = (
  number: number,
  keySuffix: string,
  name: string,
  x: number,
  y: number,
  w: number,
  h: number,
  side: "north" | "south",
  door = 0.5,
  d?: string,
  doorSide?: PlanRoom["doorSide"],
  displayNumber?: string,
): PlanRoom => ({
  key: `workshops-b2-f1-${keySuffix}`,
  number,
  name,
  x,
  y,
  w,
  h,
  side,
  door,
  ...(d ? { d } : {}),
  ...(doorSide ? { doorSide } : {}),
  ...(displayNumber?.trim() ? { displayNumber: displayNumber.trim() } : {}),
});

export const workshopsFloor1Plan: FloorPlan = {
  id: "corpus-2-workshops-floor-1",
  buildingId: 2,
  sectionId: "workshops",
  floor: 1,
  title: "Первый этаж · Мастерские",
  width: 1600,
  height: 760,
  corridor: { x: 230, y: 316, w: 1300, h: 104 },
  cores: [
    { x: 515, y: 108, w: 85, h: 208, kind: "stairs" },
    { x: 1120, y: 108, w: 82, h: 208, kind: "stairs" },
  ],
  rooms: [
    room(1, "01", "Электромонтажная лаборатория", 70, 108, 310, 208, "north", 0.65),
    room(2, "02", "Препараторская", 380, 108, 135, 208, "north", 0.52),
    room(3, "03", "Теплопункт", 600, 108, 90, 208, "north", 0.5),
    room(4, "04", "Инструментальный склад", 690, 108, 90, 208, "north", 0.5),
    room(5, "05", "Тренажёрный класс", 780, 108, 160, 208, "north", 0.5),
    room(6, "06", "Мужской туалет", 940, 108, 100, 208, "north", 0.5),
    room(7, "07", "Служебный туалет", 1040, 108, 80, 208, "north", 0.5),
    room(8, "08", "Слесарная мастерская", 1202, 108, 328, 208, "north", 0.65, "M1202 108H1530V280H1550V296H1530V316H1202Z"),
    room(16, "16", "Лаборатория насосов и компрессоров", 70, 316, 160, 114, "south", 0.75, undefined, "east"),
    room(15, "15-a", "Класс спецтехнологии машинистов", 230, 420, 145, 218, "south", 0.5),
    // На исходной фотографии номер 15 встречается дважды. Оба обозначения сохранены.
    room(15, "15-b", "Класс спецтехнологии машинистов", 375, 420, 85, 218, "south", 0.5),
    room(14, "14", "Эл. узел", 460, 420, 75, 218, "south", 0.5),
    room(13, "13", "Запасный выход", 535, 420, 65, 218, "south", 0.5),
    room(12, "12", "Класс спецтехнологии аппаратчиков химических производств", 600, 420, 275, 218, "south", 0.5),
    room(11, "11", "Препараторская мастеров ПО", 875, 420, 140, 218, "south", 0.5),
    room(10, "10", "Основной выход", 1015, 420, 75, 218, "south", 0.5),
    room(9, "09", "Слесарная мастерская", 1090, 420, 440, 218, "south", 0.65, "M1090 420H1530V580H1550V602H1530V638H1090Z"),
  ],
};

export default workshopsFloor1Plan;
