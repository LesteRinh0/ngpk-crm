import React, { useEffect, useMemo, useRef, useState } from "react";
import {
  Building2,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Edit2,
  MapPin,
  Maximize2,
  Minus,
  Plus,
  Printer,
  RotateCcw,
  Search,
  X,
  Check,
  Navigation,
  Unlink,
  Trash2,
  MessageSquare,
} from "lucide-react";
import type { BuildingId, PlanRoom, SectionId } from "./plans/types";
import {
  getAvailableFloors,
  getBuildingSection,
  getFloorPlan,
  getSectionsForBuilding,
} from "./plans/registry";

type Item = { id: number; [key: string]: any };
type TicketRoomSummary = {
  openCount: number;
  urgentCount: number;
  importantCount: number;
};
type Data = {
  buildings: Item[];
  floors: Item[];
  rooms: Item[];
  printers: Item[];
  printerHistory?: Item[];
};
type Props = {
  data: Data;
  building: number;
  floor: number;
  part: string;
  setPart: (s: string) => void;
  setBuilding: (id: number) => void;
  setFloor: (n: number) => void;
  room: Item | null;
  setRoom: (r: Item | null) => void;
  printer: Item | null;
  setPrinter: (p: Item | null) => void;
  editMode: boolean;
  setEditMode: (v: boolean) => void;
  onRequestMapManagement: () => void;
  onRestoreRoomLabels: () => void;
  restoreRoomLabelsBusy: boolean;
  onEditRoom: (r: Item) => void;
  onTogglePlacement: (r: Item) => void;
  onAddPrinter: (r: Item) => void;
  onCreateTicket: (r: Item) => void;
  roomTicketSummary: Record<number, TicketRoomSummary>;
  onEditPrinter: (p: Item) => void;
  onDetachPrinter: (p: Item) => void;
  onDeletePrinter: (p: Item) => void;
};

const getDisplayRoomNumber = (spec: PlanRoom, fallback?: string): string =>
  spec.displayNumber?.trim() || fallback || String(spec.number);

export function MapView({
  data,
  building,
  floor,
  part,
  setPart,
  setBuilding,
  setFloor,
  room,
  setRoom,
  printer,
  setPrinter,
  editMode,
  setEditMode,
  onRequestMapManagement,
  onRestoreRoomLabels,
  restoreRoomLabelsBusy,
  onEditRoom,
  onTogglePlacement,
  onAddPrinter,
  onCreateTicket,
  roomTicketSummary,
  onEditPrinter,
  onDetachPrinter,
  onDeletePrinter,
}: Props) {
  const sectionId = part as SectionId;
  const allowedFloors = getAvailableFloors(building as BuildingId, sectionId);
  const floors = allowedFloors.map((n) => ({
    id: `${building}-${part}-${n}`,
    building_id: building,
    number: n,
  }));
  const plan = getFloorPlan(building as BuildingId, sectionId, floor);

  // В старой БД основная часть корпуса №2 хранится под section_id="main-2".
  // В реестре и интерфейсе используем единый идентификатор "main".
  const databaseSectionId = building === 2 && part === "main" ? "main-2" : part;
  const floorRows = data.rooms.filter(
    (r) =>
      r.building_id === building &&
      r.floor_number === floor &&
      String(r.section_id || "main") === databaseSectionId,
  );
  const entries = useMemo<Array<{ spec: PlanRoom; db: Item }>>(
    () =>
      plan
        ? plan.rooms
            .map((spec) => ({
              spec: (() => {
                const db = data.rooms.find((r) => r.map_key === spec.key);
                const storedDisplayNumber = String(
                  db?.display_number ?? "",
                ).trim();
                return storedDisplayNumber
                  ? { ...spec, displayNumber: storedDisplayNumber }
                  : spec;
              })(),
              db: data.rooms.find((r) => r.map_key === spec.key),
            }))
            .filter((x): x is { spec: PlanRoom; db: Item } => !!x.db)
        : floorRows.map((db, i) => ({
            spec: {
              key: String(db.map_key || db.id),
              number: Number(db.number),
              name: db.name || "Кабинет",
              displayNumber: String(db.display_number ?? db.number),
              x: 0,
              y: 0,
              w: 0,
              h: 0,
              side: "north" as const,
              // Legacy DB-only rooms do not have a plan geometry;
              // they remain visible in the list unless explicitly hidden.
              hiddenOnPlan: false,
            } as PlanRoom,
            db,
          })),
    [plan, data.rooms, floorRows],
  );
  const [query, setQuery] = useState(""),
    [mobileRoomsOpen, setMobileRoomsOpen] = useState(false),
    [zoom, setZoom] = useState(1),
    [offset, setOffset] = useState({ x: 0, y: 0 }),
    [hovered, setHovered] = useState<string | null>(null);
  const canvas = useRef<HTMLDivElement>(null),
    drag = useRef<{ x: number; y: number } | null>(null);
  const queryNorm = query.trim().toLocaleLowerCase("ru");
  const printerCountLabel = (count: number) =>
    count === 1
      ? "1 принтер"
      : count >= 2 && count <= 4
        ? count + " принтера"
        : count + " принтеров";
  // Поиск выполняется по всем помещениям, чтобы подсветка найденных
  // помещений не пропадала при переключении списка и плана.
  const searchMatchedEntries = entries.filter(
    ({ spec, db }) =>
      !plan ||
      !queryNorm ||
      `${getDisplayRoomNumber(spec)} ${spec.number} ${spec.name} ${db.name || ""}`
        .toLocaleLowerCase("ru")
        .includes(queryNorm),
  );

  // В левом списке показываем только помещения, в которые разрешена
  // установка принтера. Записи помещений и их геометрия на карте
  // при этом остаются без изменений. Отсутствующий флаг трактуем
  // как разрешение, как и в остальной логике приложения.
  const visibleEntries = searchMatchedEntries.filter(
    ({ spec, db }) =>
      !spec.hiddenOnPlan && Number(db.printer_placement_allowed) !== 0,
  );

  const availableListRoomCount = entries.filter(
    ({ spec, db }) =>
      !spec.hiddenOnPlan && Number(db.printer_placement_allowed) !== 0,
  ).length;
  const planVisibleRoomCount = plan
    ? plan.rooms.filter((spec) => !spec.hiddenOnPlan).length
    : entries.filter(({ spec }) => !spec.hiddenOnPlan).length;

  // Подсветка поиска на чертеже должна учитывать все помещения,
  // включая недоступные для назначения принтера.
  const matches = new Set(searchMatchedEntries.map((e) => e.spec.key));
  const printersIn = (r: Item) =>
    data.printers.filter((p) => p.room_id === r.id);
  const selected = entries.find((x) => x.db.id === room?.id);
  const selectedPrinters = selected ? printersIn(selected.db) : [];
  const fit = () => {
    setZoom(1);
    setOffset({ x: 0, y: 0 });
  };
  const center = (spec: PlanRoom, scale = Math.max(zoom, 1.22)) => {
    const box = canvas.current?.getBoundingClientRect();
    if (!box || !plan) return;
    const base = Math.min(box.width / plan.width, box.height / plan.height);
    setZoom(scale);
    setOffset({
      x: -(spec.x + spec.w / 2 - plan.width / 2) * base * scale,
      y: -(spec.y + spec.h / 2 - plan.height / 2) * base * scale,
    });
  };
  useEffect(() => {
    fit();
    setQuery("");
  }, [building, floor, part]);
  const choose = (entry: (typeof entries)[number]) => {
    // On phones, selecting a room should return immediately to the map.
    // The room details remain visible as a floating card above the map.
    setMobileRoomsOpen(false);
    const target = entry.db.transition_plan_id;
    if (target) {
      const targetPlanId = String(target);
      const targetPart = targetPlanId.startsWith("upm-")
        ? "upm"
        : targetPlanId.startsWith("workshops-")
          ? "workshops"
          : "main";
      const targetBuilding = targetPlanId.startsWith("main-2-") ? 2 : building;
      const targetFloor = Number(targetPlanId.match(/f(\d+)/)?.[1] || floor);
      setBuilding(targetBuilding);
      setPart(targetPart);
      setFloor(targetFloor);
      const targetRoom = data.rooms.find(
        (r) => r.id === Number(entry.db.transition_room_id),
      );
      if (targetRoom) {
        setRoom(targetRoom);
        setPrinter(null);
        requestAnimationFrame(() => {
          const targetGeometry = getFloorPlan(
            targetBuilding as BuildingId,
            targetPart as SectionId,
            targetFloor,
          );
          const targetSpec = targetGeometry?.rooms.find(
            (x) => x.key === targetRoom.map_key,
          );
          if (targetSpec) center(targetSpec);
        });
      }
      return;
    }
    setRoom(entry.db);
    setPrinter(null);
  };
  const startDrag = (e: React.PointerEvent<HTMLDivElement>) => {
    if (
      (e.target as Element).closest(
        ".svg-room,.printer-marker,.map-control,.map-side",
      )
    )
      return;
    drag.current = { x: e.clientX - offset.x, y: e.clientY - offset.y };
    e.currentTarget.setPointerCapture(e.pointerId);
  };
  const moveDrag = (e: React.PointerEvent<HTMLDivElement>) => {
    if (drag.current)
      setOffset({
        x: e.clientX - drag.current.x,
        y: e.clientY - drag.current.y,
      });
  };
  const onWheel = (e: React.WheelEvent<HTMLDivElement>) => {
    const rect = canvas.current?.getBoundingClientRect();
    if (!rect) return;
    const next = Math.max(0.65, Math.min(2.2, zoom - e.deltaY * 0.001));
    const mx = e.clientX - rect.left - rect.width / 2,
      my = e.clientY - rect.top - rect.height / 2,
      k = next / zoom;
    setOffset((o) => ({ x: mx - (mx - o.x) * k, y: my - (my - o.y) * k }));
    setZoom(next);
  };
  const changeBuilding = (value: string) => {
    const nextBuilding = Number(value) as BuildingId;
    const sections = getSectionsForBuilding(nextBuilding);
    const nextSection =
      sections.find((section) => section.id === part) ?? sections[0];
    const nextPart = nextSection?.id ?? "main";
    const nextFloor = nextSection?.availableFloors.includes(floor)
      ? floor
      : nextSection?.availableFloors[0] ?? 1;

    setBuilding(nextBuilding);
    setPart(nextPart);
    setFloor(nextFloor);
    setRoom(null);
    setPrinter(null);
  };

  const printerRoomMarker = (
    entry: (typeof entries)[number],
    devices: Item[],
  ) => {
    if (!devices.length) return null;
    const s = entry.spec;
    // Один компактный маркер на помещение: иконка + количество.
    // Подпись кабинета остаётся сверху, оборудование — внизу.
    const x = s.x + s.w / 2 - 22;
    const y = s.y + s.h - 31;
    const selectedRoom = room?.id === entry.db.id;
    return (
      <g
        className={`printer-marker printer-room-marker ${selectedRoom ? "active" : ""}`}
        key={`room-printers-${entry.db.id}`}
        transform={`translate(${x} ${y})`}
        role="button"
        aria-label={`Показать ${devices.length} принтеров в помещении`}
        tabIndex={0}
        onPointerDown={(e) => e.stopPropagation()}
        onClick={(e) => {
          e.stopPropagation();
          setRoom(entry.db);
          setPrinter(null);
          setMobileRoomsOpen(false);
        }}
        onKeyDown={(e) => {
          if (e.key === "Enter" || e.key === " ") {
            e.preventDefault();
            setRoom(entry.db);
            setPrinter(null);
            setMobileRoomsOpen(false);
          }
        }}
      >
        <title>
          {devices
            .map((device) =>
              `${device.brand || ""} ${device.model_name || ""}`.trim(),
            )
            .join("\n")}
        </title>
        <rect className="printer-marker-box" width="44" height="25" rx="7" />
        <path
          className="printer-glyph"
          d="M7 5h12v6H7zM5 10h16v10H5zM9 15h8M9 18h8"
        />
        <text
          className="printer-marker-count"
          x="33"
          y="16"
          textAnchor="middle"
        >
          {devices.length}
        </text>
      </g>
    );
  };
  const renderPlan = () => {
    if (!plan)
      return (
        <svg
          viewBox="0 0 1420 790"
          className="floorplan legacy-plan"
          style={{
            transform: `translate(${offset.x}px, ${offset.y}px) scale(${zoom})`,
          }}
        >
          <defs>
            <pattern
              id="dots"
              width="20"
              height="20"
              patternUnits="userSpaceOnUse"
            >
              <circle cx="1" cy="1" r=".75" fill="#e8edeb" />
            </pattern>
          </defs>
          <rect width="1420" height="790" fill="url(#dots)" />
          <g className="architecture">
            <path
              d="M85 65H1310V720H85Z"
              fill="#fbfcfb"
              stroke="#d7dfdc"
              strokeWidth="6"
            />
            <path
              d="M105 310H1290V485H105Z"
              fill="#f2f5f3"
              stroke="#718278"
              strokeWidth="3"
            />
            <path
              d="M105 345H1290M105 450H1290"
              stroke="#e1e7e4"
              strokeWidth="2"
            />
            <rect
              x="110"
              y="325"
              width="90"
              height="145"
              fill="#eef2f0"
              stroke="#718278"
              strokeWidth="3"
            />
            <text x="128" y="405">
              ЛИФТ
            </text>
            <rect
              x="1210"
              y="325"
              width="70"
              height="145"
              fill="#eef2f0"
              stroke="#718278"
              strokeWidth="3"
            />
            <text x="1217" y="405">
              ЛИФТ
            </text>
            <rect
              x="650"
              y="321"
              width="120"
              height="153"
              fill="#f6f7f5"
              stroke="#718278"
              strokeWidth="3"
            />
            <text x="668" y="405">
              ХОЛЛ
            </text>
            <g transform="translate(250 380)">
              <path
                d="M0 25V-25L32-45L64-25V25Z"
                fill="#fff"
                stroke="#aebbb6"
                strokeWidth="2"
              />
              <path
                d="M10 15H54M18-8H46M32-45V-10"
                fill="none"
                stroke="#aebbb6"
                strokeWidth="2"
              />
              <text x="12" y="55">
                ЛЕСТНИЦА
              </text>
            </g>
            <g transform="translate(1080 380)">
              <path
                d="M0 25V-25L32-45L64-25V25Z"
                fill="#fff"
                stroke="#aebbb6"
                strokeWidth="2"
              />
              <path
                d="M10 15H54M18-8H46M32-45V-10"
                fill="none"
                stroke="#aebbb6"
                strokeWidth="2"
              />
              <text x="12" y="55">
                ЛЕСТНИЦА
              </text>
            </g>
            {roomRects().map((entry: any) => {
              const { s, db } = entry,
                ps = printersIn(db),
                placementUnavailable =
                  Number(db.printer_placement_allowed) === 0,
                isSelected = room?.id === db.id;
              return (
                <g
                  key={s.key}
                  className={`svg-room ${placementUnavailable ? "placement-unavailable" : ""}`}
                  aria-disabled={editMode && placementUnavailable}
                  tabIndex={editMode && placementUnavailable ? -1 : 0}
                  onClick={() => choose(entry)}
                >
                  <rect
                    x={s.x}
                    y={s.y}
                    width={s.w}
                    height={s.h}
                    rx="2"
                    className="room-wall"
                    fill={
                      placementUnavailable
                        ? "#303a34"
                        : isSelected
                          ? "#2b4538"
                          : "#222d27"
                    }
                    stroke={
                      placementUnavailable
                        ? "#58675e"
                        : isSelected
                          ? "#23866b"
                          : "#cfd8d4"
                    }
                    strokeWidth={isSelected ? 3 : 2}
                  />
                  {!placementUnavailable && (
                    <text
                      x={s.x + 14}
                      y={s.y + 28}
                      className="legacy-room-number"
                    >
                      {getDisplayRoomNumber(s)}
                    </text>
                  )}
                  <text x={s.x + 14} y={s.y + 51} className="legacy-room-name">
                    {db.name || "КАБИНЕТ"}
                  </text>
                  {printerRoomMarker(entry, ps)}
                </g>
              );
            })}
          </g>
        </svg>
      );
    const roomShape = (s: PlanRoom) =>
      s.d || `M${s.x} ${s.y}H${s.x + s.w}V${s.y + s.h}H${s.x}Z`;
    const door = (s: PlanRoom) => {
      const side = s.doorSide || (s.side === "north" ? "south" : "north"),
        at = s.door ?? 0.5;
      if (side === "east" || side === "west") {
        const wall = side === "west" ? s.x : s.x + s.w,
          cy = s.y + s.h * at,
          dir = side === "west" ? 1 : -1;
        return (
          <g className="door-detail" key={`door-${s.key}`}>
            <path
              d={`M${wall} ${cy - 13}v26`}
              stroke="#26312b"
              strokeWidth="5"
            />
            <path
              d={`M${wall} ${cy - 13}h${dir * 13}v26M${wall + dir * 13} ${cy - 13}A13 13 0 0 1 ${wall} ${cy}`}
              fill="none"
              stroke="#81958a"
              strokeWidth="1.1"
            />
          </g>
        );
      }
      const wall = side === "south" ? s.y + s.h : s.y,
        dir = side === "south" ? 1 : -1,
        cx = s.x + s.w * at,
        hinge = cx - 13;
      return (
        <g className="door-detail" key={`door-${s.key}`}>
          <path d={`M${cx - 13} ${wall}h26`} stroke="#26312b" strokeWidth="5" />
          <path
            d={`M${hinge} ${wall}v${dir * 13}m0 0h13M${hinge} ${wall + dir * 13}A13 13 0 0 1 ${cx} ${wall}`}
            fill="none"
            stroke="#81958a"
            strokeWidth="1.1"
          />
        </g>
      );
    };
    const core = (c: any, i: number) => (
      <g key={`core-${i}`} className="stair-core">
        <rect
          x={c.x}
          y={c.y}
          width={c.w}
          height={c.h}
          fill="#26312b"
          stroke="#87958e"
          strokeWidth="2.3"
        />
        <path
          d={`M${c.x + 7} ${c.y + 8}H${c.x + c.w - 7}V${c.y + c.h * 0.48}H${c.x + 7}Z`}
          fill="#202b25"
          stroke="#64766b"
          strokeWidth="1.3"
        />
        {Array.from({ length: 8 }, (_, n) => (
          <line
            key={n}
            x1={c.x + 9}
            x2={c.x + c.w - 9}
            y1={c.y + 15 + n * 10}
            y2={c.y + 15 + n * 10}
            stroke="#718278"
            strokeWidth="1"
          />
        ))}
        <path
          d={`M${c.x + c.w / 2} ${c.y + 20}v${c.h * 0.28}m0 0l-5-7m5 7l5-7`}
          fill="none"
          stroke="#809087"
          strokeWidth="1.5"
        />
        <text x={c.x + c.w / 2} y={c.y + c.h - 8} textAnchor="middle">
          ЛЕСТНИЦА
        </text>
      </g>
    );
    const windows = (plan.windows || []).map((window) => {
      const line =
        window.side === "north"
          ? {
              x1: window.x,
              y1: window.y,
              x2: window.x + window.width,
              y2: window.y,
            }
          : window.side === "south"
            ? {
                x1: window.x,
                y1: window.y,
                x2: window.x + window.width,
                y2: window.y,
              }
            : window.side === "west"
              ? {
                  x1: window.x,
                  y1: window.y,
                  x2: window.x,
                  y2: window.y + window.width,
                }
              : {
                  x1: window.x,
                  y1: window.y,
                  x2: window.x,
                  y2: window.y + window.width,
                };
      return <line key={window.key} className="window-marks" {...line} />;
    });
    const corridor = plan.corridor || { x: 72, y: 314, w: 1456, h: 110 };
    const wrapName = (label: string, max: number) => {
      // Wrap by words first, then split a single long word when the room
      // is too narrow. This prevents labels such as "Препараторская"
      // from crossing a partition into the neighbouring room.
      const safeMax = Math.max(1, max);
      const words = label
        .trim()
        .split(/\s+/)
        .filter(Boolean)
        .flatMap((word) => {
          if (word.length <= safeMax) return [word];
          const chunks: string[] = [];
          for (let i = 0; i < word.length; i += safeMax) {
            chunks.push(word.slice(i, i + safeMax));
          }
          return chunks;
        });
      const lines: string[] = [];
      let line = "";
      for (const word of words) {
        if (line && `${line} ${word}`.length > safeMax) {
          lines.push(line);
          line = word;
        } else {
          line = line ? `${line} ${word}` : word;
        }
      }
      if (line) lines.push(line);
      return lines;
    };
    return (
      <svg
        viewBox={`0 0 ${plan.width} ${plan.height}`}
        className="floorplan technical-plan"
        aria-label={`Схема помещений, корпус ${building}, ${plan.title}`}
        style={{
          transform: `translate(${offset.x}px, ${offset.y}px) scale(${zoom})`,
        }}
      >
        <defs>
          <pattern
            id="plan-grid"
            width="24"
            height="24"
            patternUnits="userSpaceOnUse"
          >
            <path
              d="M24 0H0V24"
              fill="none"
              stroke="#2e3b34"
              strokeWidth=".8"
            />
          </pattern>
        </defs>
        <rect
          x="0"
          y="0"
          width={plan.width}
          height={plan.height}
          fill="url(#plan-grid)"
        />
        <rect
          x="62"
          y="92"
          width="1476"
          height="558"
          fill="#1d2722"
          stroke="#60766a"
          strokeWidth="7"
        />
        <rect
          x={corridor.x}
          y={corridor.y}
          width={corridor.w}
          height={corridor.h}
          fill="#26312b"
          stroke="#58695f"
          strokeWidth="2.2"
        />
        <path
          d={`M${corridor.x + 2} ${corridor.y + 18}H${corridor.x + corridor.w - 2}M${corridor.x + 2} ${corridor.y + corridor.h - 17}H${corridor.x + corridor.w - 2}`}
          fill="none"
          stroke="#3b4941"
          strokeWidth="1"
          strokeDasharray="5 5"
        />
        <text
          x={corridor.x + corridor.w / 2}
          y={corridor.y + corridor.h / 2 + 4}
          textAnchor="middle"
          className="corridor-label"
        >
          КОРИДОР
        </text>
        {windows}
        {plan.rooms.map((planSpec) => {
          if (planSpec.hiddenOnPlan) return null;
          const entry = entries.find((e) => e.spec.key === planSpec.key);
          if (!entry) return null;
          const s = entry.spec;
          const p = printersIn(entry.db),
            roomTickets = roomTicketSummary[Number(entry.db.id)],
            isSelected = room?.id === entry.db.id,
            placementUnavailable =
              Number(entry.db.printer_placement_allowed) === 0,
            match = !!queryNorm && matches.has(s.key),
            fill = placementUnavailable
              ? "#303a34"
              : isSelected
                ? "#304c3b"
                : hovered === s.key
                  ? "#2d4035"
                  : p.length
                    ? "#293a30"
                    : match
                      ? "#2d4035"
                      : "#222d27";
          // Center captions in narrow rooms. The two adjacent toilets on
          // corpus 2, floor 2 are represented by one combined room 5–6.
          const mergedToiletCaption = s.key === "b2-f2-05";
          const centeredCaption =
            s.key === "room-b1-f2-02" || mergedToiletCaption;
          const captionX = centeredCaption ? s.x + s.w / 2 : s.x + 14;
          const captionLabel = mergedToiletCaption
            ? "Женский туалет / Служебный туалет"
            : entry.db.name || s.name;
          const captionLines = mergedToiletCaption
            ? ["Женский", "туалет /", "Служебный", "туалет"]
            : wrapName(captionLabel, Math.max(9, Math.floor((s.w - 24) / 7)));
          return (
            <g
              id={s.key}
              key={s.key}
              className={`svg-room ${placementUnavailable ? "placement-unavailable" : ""}`}
              onPointerDown={(e) => e.stopPropagation()}
              onClick={() => choose(entry)}
              onPointerEnter={() => {
                if (!placementUnavailable) setHovered(s.key);
              }}
              onPointerLeave={() => setHovered(null)}
              role="button"
              aria-label={`Помещение ${getDisplayRoomNumber(s, mergedToiletCaption ? "5–6" : undefined)}, ${captionLabel}`}
              aria-disabled={editMode && placementUnavailable}
              tabIndex={editMode && placementUnavailable ? -1 : 0}
              onKeyDown={(e) => {
                if (e.key === "Enter" || e.key === " ") {
                  e.preventDefault();
                  choose(entry);
                }
              }}
            >
              <path
                d={roomShape(s)}
                fill={fill}
                stroke={
                  roomTickets?.urgentCount
                    ? "#cf6559"
                    : roomTickets?.importantCount
                      ? "#c4933c"
                      : roomTickets?.openCount
                        ? "#7399b2"
                        : placementUnavailable
                          ? "#58675e"
                          : isSelected
                            ? "#27866a"
                            : "#87968e"
                }
                strokeWidth={
                  roomTickets?.openCount ? 4 : placementUnavailable ? 1.8 : isSelected ? 3.5 : 2.1
                }
                className="room-wall"
              />
              {roomTickets && roomTickets.openCount > 0 && (
                <g
                  className={`room-ticket-map-marker ${roomTickets.urgentCount ? "urgent" : roomTickets.importantCount ? "important" : ""}`}
                  pointerEvents="none"
                >
                  <title>
                    {roomTickets.openCount} открытых заявок
                    {roomTickets.urgentCount ? ", срочных: " + roomTickets.urgentCount : ""}
                    {roomTickets.importantCount ? ", важных: " + roomTickets.importantCount : ""}
                  </title>
                  <rect x={s.x + 5} y={s.y + 5} width="23" height="16" rx="6" />
                  <text x={s.x + 16.5} y={s.y + 16.5} textAnchor="middle">
                    {roomTickets.openCount > 9 ? "9+" : roomTickets.openCount}
                  </text>
                </g>
              )}
              {!placementUnavailable && (
                <text
                  x={
                    mergedToiletCaption
                      ? s.x + s.w / 2
                      : s.x + Math.min(s.w / 2, 20)
                  }
                  y={s.y + Math.min(42, s.h * 0.26)}
                  textAnchor={
                    mergedToiletCaption || s.w < 90 ? "middle" : "start"
                  }
                  className="plan-room-number"
                >
                  {getDisplayRoomNumber(
                    s,
                    mergedToiletCaption ? "5–6" : undefined,
                  )}
                </text>
              )}
              <text
                x={captionX}
                y={s.y + Math.min(65, s.h * 0.38)}
                textAnchor={centeredCaption ? "middle" : "start"}
                className="plan-room-caption"
              >
                <title>{captionLabel}</title>
                {captionLines.map((line, i) => (
                  <tspan key={i} x={captionX} dy={i === 0 ? 0 : 12}>
                    {line}
                  </tspan>
                ))}
              </text>
              {p.length > 0 && (
                <circle
                  cx={s.x + s.w - 11}
                  cy={s.y + 12}
                  r="4.5"
                  className="equipment-dot"
                />
              )}
              {door(s)}
              {printerRoomMarker(entry, p)}
            </g>
          );
        })}
        {plan.cores.map(core)}
        {plan.buildingId === 2 &&
          plan.sectionId === "main" &&
          plan.floor === 1 && (
            <g className="technical-fixture">
              <rect
                x="768"
                y="562"
                width="100"
                height="76"
                fill="#26312b"
                stroke="#64766b"
                strokeWidth="1.4"
              />
              <text x="818" y="602" textAnchor="middle">
                ПОСТ ВАХТЫ
              </text>
            </g>
          )}
        <g className="plan-stamp">
          <text x="82" y="686">
            УЧЕБНЫЙ КОРПУС №{building}
          </text>
        </g>
      </svg>
    );
  };
  // Adapter for the legacy floors keeps their existing SVG and records untouched.
  const roomRects = () =>
    floorRows.map((db: any, i: number) => {
      const w = 200,
        h = 160;
      const x = 130 + (i % 5) * 230,
        y = i < 5 ? 94 : 570;
      return {
        s: {
          key: String(db.id),
          number: db.number,
          name: db.name,
          x,
          y,
          w,
          h,
          side: i < 5 ? "north" : "south",
        },
        db,
      };
    });
  return (
    <main
      className={`map-layout ${mobileRoomsOpen ? "mobile-rooms-open" : "mobile-rooms-closed"}`}
    >
      <aside className="map-side">
        <div className="mobile-rooms-header">
          <button
            type="button"
            className="mobile-rooms-toggle"
            aria-expanded={mobileRoomsOpen}
            onClick={() => setMobileRoomsOpen((open) => !open)}
          >
            <span className="mobile-rooms-grip" />
            <span>
              <b>Помещения</b>
              <small>
                {availableListRoomCount} доступно ·{" "}
                {floor === 0 ? "нулевой этаж" : `${floor} этаж`}
              </small>
            </span>
            <ChevronDown size={18} />
          </button>
          <label className="mobile-floor-picker" aria-label="Выбрать этаж">
            <span>Этаж</span>
            <select
              value={floor}
              onChange={(e) => {
                setFloor(Number(e.target.value));
                setRoom(null);
                setPrinter(null);
              }}
            >
              {allowedFloors.map((floorNumber) => (
                <option key={floorNumber} value={floorNumber}>
                  {floorNumber === 0 ? "0 этаж" : `${floorNumber} этаж`}
                </option>
              ))}
            </select>
          </label>
        </div>
        <div className="map-side-building-picker">
          <div className="eyebrow map-building-eyebrow">КОРПУС</div>
          <div className="floor-pills map-building-pills" aria-label="Выбрать корпус">
            {data.buildings.map((b) => (
              <button
                key={b.id}
                type="button"
                className={building === Number(b.id) ? "active" : ""}
                aria-pressed={building === Number(b.id)}
                onClick={() => changeBuilding(String(b.id))}
              >
                {b.name}
              </button>
            ))}
          </div>
        </div>
        <div className="map-side-head">
          <div className="eyebrow map-section-eyebrow">ЧАСТЬ ЗДАНИЯ</div>
          <div className="floor-pills">
            {getSectionsForBuilding(building as BuildingId).map((section) => (
              <button
                key={`${section.buildingId}-${section.id}`}
                className={part === section.id ? "active" : ""}
                onClick={() => {
                  setPart(section.id);
                  setFloor(section.availableFloors[0] ?? 1);
                  setRoom(null);
                  setPrinter(null);
                }}
              >
                {section.name}
              </button>
            ))}
          </div>
          <div className="map-side-floor">
            <div>
              <span className="eyebrow">ТЕКУЩИЙ ЭТАЖ</span>
              <strong>{floor === 0 ? "Нулевой этаж" : `${floor} этаж`}</strong>
            </div>
            <div className="floor-stepper">
              <button
                title="Предыдущий этаж"
                onClick={() => {
                  const i = floors.findIndex((f) => f.number === floor);
                  if (i > 0) {
                    setFloor(floors[i - 1].number);
                    setRoom(null);
                    setPrinter(null);
                  }
                }}
              >
                <ChevronLeft size={14} />
              </button>
              <button
                title="Следующий этаж"
                onClick={() => {
                  const i = floors.findIndex((f) => f.number === floor);
                  if (i < floors.length - 1) {
                    setFloor(floors[i + 1].number);
                    setRoom(null);
                    setPrinter(null);
                  }
                }}
              >
                <ChevronRight size={14} />
              </button>
            </div>
          </div>
          <div className="floor-pills">
            {floors.map((f) => (
              <button
                key={f.id}
                className={floor === f.number ? "active" : ""}
                onClick={() => {
                  setFloor(f.number);
                  setRoom(null);
                  setPrinter(null);
                }}
              >
                {f.number === 0 ? "0" : `${f.number} этаж`}
              </button>
            ))}
          </div>
        </div>
        {plan ? (
          <>
            <div className="room-list-head">
              <div>
                <b>Помещения</b>
                <span>{availableListRoomCount} доступно</span>
              </div>
            </div>
            <label className="room-search">
              <Search size={16} />
              <input
                aria-label="Поиск помещения"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="Номер или название"
              />
              {query && (
                <button title="Очистить поиск" onClick={() => setQuery("")}>
                  <X size={14} />
                </button>
              )}
            </label>
            <div className="room-list">
              {visibleEntries.length ? (
                visibleEntries.map((entry) => {
                  const count = printersIn(entry.db).length,
                    isSelected = room?.id === entry.db.id,
                    placementUnavailable =
                      Number(entry.db.printer_placement_allowed) === 0;
                  return (
                    <button
                      key={entry.spec.key}
                      className={`room-list-item ${isSelected ? "selected" : ""} ${count ? "has-equipment" : ""} ${placementUnavailable ? "placement-unavailable" : ""}`}
                      disabled={editMode && placementUnavailable}
                      aria-disabled={editMode && placementUnavailable}
                      onClick={() => {
                        choose(entry);
                        setMobileRoomsOpen(false);
                      }}
                    >
                      <span className="room-list-number">
                        {getDisplayRoomNumber(entry.spec)}
                      </span>
                      <span className="room-list-copy">
                        <b>{entry.db.name || entry.spec.name}</b>
                        <small>
                          {count
                            ? printerCountLabel(count)
                            : "Без оборудования"}
                        </small>
                      </span>
                      <i
                        className={
                          count ? "equipment-indicator" : "empty-indicator"
                        }
                      />
                    </button>
                  );
                })
              ) : (
                <div className="no-results">
                  <Search size={17} />
                  <b>Ничего не найдено</b>
                  <span>Измените номер или название помещения.</span>
                </div>
              )}
            </div>
          </>
        ) : (
          <>
            <div className="room-list-head">
              <div>
                <b>Помещения</b>
                <span>{availableListRoomCount} доступно</span>
              </div>
            </div>
            <label className="room-search">
              <Search size={16} />
              <input
                aria-label="Поиск помещения"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="Номер или название"
              />
              {query && (
                <button title="Очистить поиск" onClick={() => setQuery("")}>
                  <X size={14} />
                </button>
              )}
            </label>
            <div className="room-list">
              {visibleEntries.length ? (
                visibleEntries.map((entry) => {
                  const count = printersIn(entry.db).length;
                  return (
                    <button
                      key={entry.spec.key}
                      className={`room-list-item ${room?.id === entry.db.id ? "selected" : ""} ${count ? "has-equipment" : ""}`}
                      onClick={() => {
                        choose(entry);
                        setMobileRoomsOpen(false);
                      }}
                    >
                      <span className="room-list-number">
                        {getDisplayRoomNumber(entry.spec)}
                      </span>
                      <span className="room-list-copy">
                        <b>
                          {entry.db.name ||
                            `Кабинет ${getDisplayRoomNumber(entry.spec)}`}
                        </b>
                        <small>
                          {count
                            ? printerCountLabel(count)
                            : "Без оборудования"}
                        </small>
                      </span>
                      <i
                        className={
                          count ? "equipment-indicator" : "empty-indicator"
                        }
                      />
                    </button>
                  );
                })
              ) : (
                <div className="no-results">
                  <Search size={17} />
                  <b>
                    {queryNorm
                      ? "Ничего не найдено"
                      : "Нет доступных помещений"}
                  </b>
                  <span>
                    {queryNorm
                      ? "Измените номер или название помещения."
                      : "Все помещения этого этажа исключены из размещения принтеров."}
                  </span>
                </div>
              )}
            </div>
          </>
        )}
        {selected && (
          <section className="room-info">
            <div className="room-info-heading">
              <div>
                <span className="eyebrow">ПОМЕЩЕНИЕ</span>
                <h2>
                  {getDisplayRoomNumber(selected.spec)}{" "}
                  <small>{selected.db.name || selected.spec.name}</small>
                </h2>
              </div>
              <button
                title="Закрыть сведения"
                aria-label="Закрыть сведения"
                onClick={() => {
                  setRoom(null);
                  setPrinter(null);
                }}
              >
                <X size={15} />
              </button>
            </div>
            <div className="room-meta">
              <span>{floor === 0 ? "Нулевой этаж" : `${floor} этаж`}</span>
              <span>{printerCountLabel(selectedPrinters.length)}</span>
            </div>
            {(roomTicketSummary[Number(selected.db.id)]?.openCount || 0) > 0 && (
              <div className={`room-ticket-summary ${roomTicketSummary[Number(selected.db.id)]?.urgentCount ? "urgent" : roomTicketSummary[Number(selected.db.id)]?.importantCount ? "important" : ""}`}>
                <MessageSquare size={15} />
                <span>
                  Открытых заявок: <b>{roomTicketSummary[Number(selected.db.id)]?.openCount}</b>
                  {(roomTicketSummary[Number(selected.db.id)]?.urgentCount || 0) > 0 && <small> · Срочных: {roomTicketSummary[Number(selected.db.id)]?.urgentCount}</small>}
                  {(roomTicketSummary[Number(selected.db.id)]?.importantCount || 0) > 0 && <small> · Важных: {roomTicketSummary[Number(selected.db.id)]?.importantCount}</small>}
                </span>
              </div>
            )}
            {editMode &&
              Number(selected.db.printer_placement_allowed) === 0 &&
              selectedPrinters.length > 0 && (
                <div className="form-hint">
                  В помещении уже установлен принтер. Существующая привязка
                  сохранена.
                </div>
              )}
            {Number(selected.db.printer_placement_allowed) !== 0 && (
              <div className="room-edit-actions room-add-actions">
                <button
                  className="room-add-printer-button"
                  onClick={() => onAddPrinter(selected.db)}
                >
                  <Plus size={15} />
                  Добавить принтер в этот кабинет
                </button>
              </div>
            )}
            <div className="room-edit-actions room-ticket-actions">
              <button
                className="room-create-ticket-button"
                onClick={() => onCreateTicket(selected.db)}
              >
                <MessageSquare size={15} />
                Создать заявку
              </button>
            </div>
            {(Number(selected.db.printer_placement_allowed) !== 0 ||
              editMode) && (
              <div className="room-edit-actions">
                <button onClick={() => onEditRoom(selected.db)}>
                  <Edit2 size={14} />
                  Номер и название
                </button>
                {editMode && (
                  <button onClick={() => onTogglePlacement(selected.db)}>
                    {Number(selected.db.printer_placement_allowed) === 0
                      ? "Разрешить установку"
                      : "Запретить установку"}
                  </button>
                )}
              </div>
            )}
            {selectedPrinters.map((p) => (
              <div className="device-card-wrap" key={p.id}>
                <button
                  className={`device-card ${printer?.id === p.id ? "active" : ""}`}
                  onClick={() => setPrinter(p)}
                >
                  <span className="device-card-icon">
                    <Printer size={16} />
                  </span>
                  <span>
                    <b>
                      {p.brand} {p.model_name}
                    </b>
                    <small>
                      {p.cartridge_name ||
                        p.cartridge_article_number ||
                        "Картридж не указан"}
                      {p.responsible ? ` · ${p.responsible}` : ""}
                    </small>
                  </span>
                </button>
                {editMode && (
                  <div className="device-actions">
                    <button
                      title="Редактировать принтер"
                      aria-label="Редактировать принтер"
                      onClick={() => onEditPrinter(p)}
                    >
                      <Edit2 size={13} />
                    </button>
                    <button
                      title="Отвязать от помещения"
                      aria-label="Отвязать от помещения"
                      onClick={() => onDetachPrinter(p)}
                    >
                      <Unlink size={13} />
                    </button>
                    <button
                      title="Удалить принтер"
                      aria-label="Удалить принтер"
                      className="delete-device"
                      onClick={() => onDeletePrinter(p)}
                    >
                      <Trash2 size={13} />
                    </button>
                  </div>
                )}
              </div>
            ))}
          </section>
        )}
      </aside>
      <section className="map-stage">
        <header className="map-stage-head">
          <div className="map-stage-title">
            <div className="eyebrow">
              <span className="live-dot" />
              ПЛАН ЭТАЖА
            </div>
            <div className="mobile-map-nav" aria-label="Навигация по зданию">
              <label className="mobile-building-select">
                <span>Корпус</span>
                <select
                  aria-label="Выбрать корпус"
                  value={building}
                  onChange={(e) => changeBuilding(e.target.value)}
                >
                  {data.buildings.map((item) => (
                    <option key={item.id} value={item.id}>
                      {item.name || "Корпус " + item.id}
                    </option>
                  ))}
                </select>
              </label>
              <label>
                <span>Часть здания</span>
                <select
                  aria-label="Выбрать часть здания"
                  value={part}
                  onChange={(e) => {
                    const nextPart = e.target.value as SectionId;
                    const section = getSectionsForBuilding(
                      building as BuildingId,
                    ).find((item) => item.id === nextPart);
                    setPart(nextPart);
                    setFloor(section?.availableFloors?.[0] ?? 1);
                    setRoom(null);
                    setPrinter(null);
                  }}
                >
                  {getSectionsForBuilding(building as BuildingId).map(
                    (section) => (
                      <option key={section.id} value={section.id}>
                        {section.name}
                      </option>
                    ),
                  )}
                </select>
              </label>
              <label>
                <span>Этаж</span>
                <select
                  aria-label="Выбрать этаж"
                  value={floor}
                  onChange={(e) => {
                    setFloor(Number(e.target.value));
                    setRoom(null);
                    setPrinter(null);
                  }}
                >
                  {allowedFloors.map((floorNumber) => (
                    <option key={floorNumber} value={floorNumber}>
                      {floorNumber === 0 ? "0 этаж" : `${floorNumber} этаж`}
                    </option>
                  ))}
                </select>
              </label>
            </div>
            <div className="mobile-floor-quick-pick" aria-label="Быстрый выбор этажа">
              {allowedFloors.map((floorNumber) => (
                <button
                  key={floorNumber}
                  type="button"
                  className={floor === floorNumber ? "active" : ""}
                  aria-pressed={floor === floorNumber}
                  onClick={() => {
                    setFloor(floorNumber);
                    setRoom(null);
                    setPrinter(null);
                  }}
                >
                  {floorNumber === 0 ? "0 этаж" : String(floorNumber) + " этаж"}
                </button>
              ))}
            </div>
            <h1>
              {getBuildingSection(building as BuildingId, part as SectionId)
                ?.name || "Часть здания"}
              <i>/</i>
              {floor === 0 ? "Нулевой этаж" : `${floor} этаж`}
            </h1>
          </div>
          <div className="map-stage-actions">
            <button
              type="button"
              className={`map-manage-toggle ${editMode ? "active" : ""}`}
              onClick={() => {
                if (editMode) {
                  setEditMode(false);
                  return;
                }
                onRequestMapManagement();
              }}
            >
              <Edit2 size={13} />
              {editMode ? "Завершить управление" : "Управление"}
            </button>
            {editMode && (
              <button
                type="button"
                className="map-manage-toggle map-restore-labels"
                onClick={onRestoreRoomLabels}
                disabled={restoreRoomLabelsBusy}
                title="Вернуть исходные названия и номера помещений"
              >
                <RotateCcw size={13} />
                {restoreRoomLabelsBusy ? "Восстанавливаем…" : "Вернуть кабинеты"}
              </button>
            )}
            <span className="room-total">
              <Building2 size={14} />
              {planVisibleRoomCount} помещений
            </span>
          </div>
        </header>
        <div className="map-paper">
          <div
            className="map-canvas"
            ref={canvas}
            onPointerDown={startDrag}
            onPointerMove={moveDrag}
            onPointerUp={() => (drag.current = null)}
            onPointerCancel={() => (drag.current = null)}
            onWheel={onWheel}
          >
            {plan ? (
              renderPlan()
            ) : (
              <div className="upm-empty-plan">План будет добавлен позже</div>
            )}
          </div>
          <div className="map-control map-zoom">
            <button
              title="Уменьшить"
              onClick={() => setZoom((z) => Math.max(0.65, z - 0.12))}
            >
              <Minus size={16} />
            </button>
            <span>{Math.round(zoom * 100)}%</span>
            <button
              title="Увеличить"
              onClick={() => setZoom((z) => Math.min(2.2, z + 0.12))}
            >
              <Plus size={16} />
            </button>
            <i />
            <button title="Вписать план" onClick={fit}>
              <RotateCcw size={15} />
            </button>
            <button
              title="На весь экран"
              onClick={() => canvas.current?.requestFullscreen()}
            >
              <Maximize2 size={15} />
            </button>
          </div>
          <div className="map-legend">
            <span>
              <i className="legend-equipment" />
              Помещение с принтером
            </span>
            <span>
              <i className="legend-room" />
              Свободное помещение
            </span>
            <small>
              Колёсико мыши — масштаб · перетаскивание — перемещение
            </small>
          </div>
        </div>
      </section>
    </main>
  );
}
