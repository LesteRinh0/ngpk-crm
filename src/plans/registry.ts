import type {
  BuildingId,
  BuildingSection,
  SectionId,
  FloorPlan,
  FloorPlanEntry,
} from "./types";

import { floorPlans } from "../floorPlans";
import { corpus1FloorPlans } from "../corpus1Plans";
import { upmFloorPlans } from "../upmPlans";
import { workshopsFloor1Plan } from "./corpus-2/workshops/floor-1";
import { workshopsFloor2Plan } from "./corpus-2/workshops/floor-2";

export interface BuildingDefinition {
  id: BuildingId;
  name: string;
}

export const buildings: BuildingDefinition[] = [
  { id: 1, name: "Корпус 1" },
  { id: 2, name: "Корпус 2" },
];

export const buildingSections: BuildingSection[] = [
  {
    id: "main",
    buildingId: 1,
    name: "Основная часть",
    availableFloors: [1, 2, 3, 4],
  },
  {
    id: "upm",
    buildingId: 1,
    name: "УПМ",
    availableFloors: [1, 2],
  },
  {
    id: "main",
    buildingId: 2,
    name: "Основная часть",
    availableFloors: [1, 2, 3],
  },
  {
    id: "workshops",
    buildingId: 2,
    name: "Мастерские",
    availableFloors: [1, 2],
  },
];

export function createFloorPlanId(
  buildingId: BuildingId,
  sectionId: SectionId,
  floor: number,
): string {
  return `corpus-${buildingId}-${sectionId}-floor-${floor}`;
}

const entries: FloorPlanEntry[] = [];

function addReadyPlans(
  buildingId: BuildingId,
  sectionId: SectionId,
  plans: Record<number, FloorPlan>,
): void {
  for (const [floorKey, sourcePlan] of Object.entries(plans)) {
    const floor = Number(floorKey);
    const id = createFloorPlanId(buildingId, sectionId, floor);
    const plan: FloorPlan = {
      ...sourcePlan,
      id,
      buildingId,
      sectionId,
    };
    entries.push({
      id,
      buildingId,
      sectionId,
      floor,
      title: sourcePlan.title,
      status: "ready",
      plan,
    });
  }
}

addReadyPlans(1, "main", corpus1FloorPlans);
addReadyPlans(1, "upm", upmFloorPlans);
addReadyPlans(2, "main", floorPlans);
addReadyPlans(2, "workshops", {
  1: workshopsFloor1Plan,
  2: workshopsFloor2Plan,
});

export const floorPlanRegistry: FloorPlanEntry[] = entries;

export function getSectionsForBuilding(
  buildingId: BuildingId,
): BuildingSection[] {
  return buildingSections.filter(
    (section) => section.buildingId === buildingId,
  );
}

export function getBuildingSection(
  buildingId: BuildingId,
  sectionId: SectionId,
): BuildingSection | undefined {
  return buildingSections.find(
    (section) =>
      section.buildingId === buildingId && section.id === sectionId,
  );
}

export function getAvailableFloors(
  buildingId: BuildingId,
  sectionId: SectionId,
): number[] {
  return [...(getBuildingSection(buildingId, sectionId)?.availableFloors || [])];
}

export function getFloorPlanEntry(
  buildingId: BuildingId,
  sectionId: SectionId,
  floor: number,
): FloorPlanEntry | undefined {
  return floorPlanRegistry.find(
    (entry) =>
      entry.buildingId === buildingId &&
      entry.sectionId === sectionId &&
      entry.floor === floor,
  );
}

export function getFloorPlan(
  buildingId: BuildingId,
  sectionId: SectionId,
  floor: number,
): FloorPlan | undefined {
  const entry = getFloorPlanEntry(buildingId, sectionId, floor);
  return entry?.status === "ready" ? entry.plan : undefined;
}

export function isFloorPlanReady(
  buildingId: BuildingId,
  sectionId: SectionId,
  floor: number,
): boolean {
  return getFloorPlanEntry(buildingId, sectionId, floor)?.status === "ready";
}

export function isFloorAvailable(
  buildingId: BuildingId,
  sectionId: SectionId,
  floor: number,
): boolean {
  return getAvailableFloors(buildingId, sectionId).includes(floor);
}

export function getPlansForSection(
  buildingId: BuildingId,
  sectionId: SectionId,
): FloorPlanEntry[] {
  return floorPlanRegistry
    .filter(
      (entry) =>
        entry.buildingId === buildingId &&
        entry.sectionId === sectionId,
    )
    .sort((a, b) => a.floor - b.floor);
}

export function getPlanStatistics() {
  const ready = floorPlanRegistry.filter(
    (entry) => entry.status === "ready",
  );
  return {
    buildings: buildings.length,
    sections: buildingSections.length,
    totalPlans: floorPlanRegistry.length,
    readyPlans: ready.length,
    pendingPlans: floorPlanRegistry.length - ready.length,
    totalRooms: ready.reduce(
      (sum, entry) => sum + (entry.plan?.rooms.length || 0),
      0,
    ),
  };
}
