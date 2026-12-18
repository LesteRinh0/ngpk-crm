/**
 * PRINTОFFICE
 * Общие типы геометрии и планов этажей.
 */

export type BuildingId = 1 | 2;

export type SectionId = "main" | "upm" | "workshops";

export type RoomSide = "north" | "south";

export type DoorSide = "north" | "south" | "east" | "west";

export interface PlanPoint {
  x: number;
  y: number;
}

export interface PlanRect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface PlanLine {
  x1: number;
  y1: number;
  x2: number;
  y2: number;
}

export type RoomGeometry =
  | { type: "rect" }
  | { type: "path"; d: string }
  | { type: "polygon"; points: PlanPoint[] };

export interface PlanRoom {
  /** Stable unique key of a room across the application. */
  key: string;
  /** Stable internal ordinal used by legacy records and room keys. Do not change when relabelling a room. */
  number: number;
  /** Optional real room number shown in the UI (supports values such as "29а", "A-12", or "125"). */
  displayNumber?: string;
  name: string;
  x: number;
  y: number;
  w: number;
  h: number;
  side: RoomSide;
  door?: number;
  doorSide?: DoorSide;
  /** Optional custom SVG path for non-rectangular rooms. */
  d?: string;
  geometry?: RoomGeometry;

  /**
   * Если true, помещение полностью скрывается из чертежа
   * и левого списка. Запись SQLite и привязки принтеров
   * при этом не удаляются.
   */
  hiddenOnPlan?: boolean;
}

export interface PlanWall {
  key: string;
  start: PlanPoint;
  end: PlanPoint;
  thickness?: number;
  kind?: "outer" | "partition";
}

export interface PlanDoor {
  key: string;
  x: number;
  y: number;
  width: number;
  side: DoorSide;
  openingAngle?: number;
  roomKey?: string;
}

export interface PlanWindow {
  key: string;
  x: number;
  y: number;
  width: number;
  side: DoorSide;
}

export type ArchitecturalElementKind = "stairs" | "lift" | "vestibule";

export interface ArchitecturalElement extends PlanRect {
  key?: string;
  kind: ArchitecturalElementKind;
  d?: string;
  label?: string;
}

export interface PlanCorridor extends PlanRect {
  label?: string;
}

export interface FloorPlan {
  id?: string;
  floor: number;
  title: string;
  width: number;
  height: number;
  buildingId?: BuildingId;
  sectionId?: SectionId;
  rooms: PlanRoom[];
  cores: ArchitecturalElement[];
  corridor?: PlanCorridor;
  walls?: PlanWall[];
  doors?: PlanDoor[];
  windows?: PlanWindow[];
  outline?: string;
  sourceImage?: string;
}

export interface BuildingSection {
  id: SectionId;
  buildingId: BuildingId;
  name: string;
  availableFloors: number[];
  pendingFloors?: number[];
}

export interface FloorPlanEntry {
  id: string;
  buildingId: BuildingId;
  sectionId: SectionId;
  floor: number;
  title: string;
  status: "ready" | "pending";
  plan?: FloorPlan;
}
