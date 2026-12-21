import React, { useEffect, useMemo, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import {
  Map as MapIcon,
  Printer,
  Search,
  Plus,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  MapPin,
  Layers,
  ZoomIn,
  ZoomOut,
  Maximize2,
  Edit2,
  Trash2,
  X,
  Check,
  Package,
  Building2,
  MoreHorizontal,
  Navigation,
  Command,
  AlertCircle,
  Eye,
  EyeOff,
  ClipboardList,
  MessageSquare,
  AlertTriangle,
  CheckCircle2,
  Flag,
} from "lucide-react";
import "./style.css";
import { MapView } from "./MapView";
import { floorPlanRegistry, getAvailableFloors } from "./plans/registry";
import type { BuildingId, SectionId } from "./plans/types";

import { PrinterDialog } from "./PrinterDialog";
import { CatalogTools } from "./CatalogTools";
type Item = { id: number; [k: string]: any };
type Data = {
  buildings: Item[];
  floors: Item[];
  rooms: Item[];
  models: Item[];
  cartridges: Item[];
  compatibility: Item[];
  printers: Item[];
  printerHistory: Item[];
};

type ActivityEntry = {
  id: number | string;
  actor_name: string;
  actor_role: "editor" | "owner";
  action: string;
  entity_type: string;
  entity_id: string;
  summary: string;
  before_data: Record<string, any> | null;
  after_data: Record<string, any> | null;
  request_data: Record<string, any>;
  request_method?: string | null;
  request_path?: string | null;
  created_at: string;
};

type SupportTicket = {
  id: number | string;
  room_id: number | null;
  room_label: string;
  requester_name: string;
  requester_phone: string;
  issue: string;
  created_by_name: string;
  status: "open" | "completed";
  is_urgent: boolean;
  is_important: boolean;
  completed_at?: string | null;
  completed_by?: string;
  created_at: string;
  updated_at: string;
};

type TicketRoomSummary = {
  openCount: number;
  urgentCount: number;
  importantCount: number;
};

const DISPLAY_NAME_STORAGE_KEY = "ngpk-crm-activity-name-v1";

function readSavedDisplayName(): string {
  try {
    return window.localStorage.getItem(DISPLAY_NAME_STORAGE_KEY) || "";
  } catch {
    return "";
  }
}

function normalizeDisplayName(value: string): string {
  return value.replace(/[\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim().slice(0, 48);
}

function ActivityNameField({
  value,
  onChange,
}: {
  value: string;
  onChange: (value: string) => void;
}) {
  return (
    <label className="activity-name-field">
      <span>ФИО</span>
      <input
        className="activity-name-input"
        type="text"
        value={value}
        onChange={(event) => onChange(event.target.value)}
        placeholder="Например, Иванов Иван Иванович"
        autoComplete="name"
        maxLength={48}
        required
      />
    </label>
  );
}

const activityFieldLabels: Record<string, string> = {
  name: "Название",
  display_number: "Номер кабинета",
  inventory: "Инвентарный номер",
  brand: "Производитель",
  model: "Модель",
  room_id: "Помещение",
  building_id: "Корпус",
  floor_number: "Этаж",
  section_id: "Часть здания",
  room_building_id: "Корпус принтера",
  room_section_id: "Часть здания принтера",
  room_floor_number: "Этаж принтера",
  room_display_number: "Кабинет принтера",
  room_name: "Название помещения",
  status: "Статус",
  cartridge_id: "Картридж",
  responsible: "Ответственный",
  serial_number: "Серийный номер",
  note: "Примечание",
  printer_placement_allowed: "Размещение принтеров",
  technology: "Технология",
  color_mode: "Цветность",
  print_format: "Формат",
  article_number: "Артикул",
  color: "Цвет",
  manufacturer: "Производитель",
  cartridge_type: "Тип картриджа",
  yield_pages: "Ресурс, страниц",
  last_refill_date: "Дата заправки",
  last_cartridge_change_date: "Дата замены картриджа",
};

function formatActivityValue(value: unknown): string {
  if (value === null || value === undefined || value === "") return "—";
  if (value === true) return "Да";
  if (value === false) return "Нет";
  if (Array.isArray(value)) return value.join(", ") || "—";
  if (typeof value === "object") return JSON.stringify(value);
  return String(value);
}

function getActivityChanges(entry: ActivityEntry) {
  const before = entry.before_data || {};
  const after = entry.after_data || {};
  const preferred = [
    "name", "display_number", "inventory", "brand", "model", "room_id",
    "building_id", "section_id", "floor_number", "room_building_id",
    "room_section_id", "room_floor_number", "room_display_number", "room_name",
    "status", "cartridge_id", "responsible", "serial_number", "note",
    "printer_placement_allowed", "technology", "color_mode", "print_format",
    "article_number", "color", "manufacturer", "cartridge_type", "yield_pages",
    "last_refill_date", "last_cartridge_change_date",
  ];
  const keys = [...new Set([...Object.keys(before), ...Object.keys(after)])]
    .filter((key) => !["id", "created_at", "updated_at"].includes(key));
  keys.sort((a, b) => {
    const ai = preferred.indexOf(a);
    const bi = preferred.indexOf(b);
    return (ai < 0 ? 999 : ai) - (bi < 0 ? 999 : bi);
  });
  return keys
    .filter((key) => JSON.stringify(before[key] ?? null) !== JSON.stringify(after[key] ?? null))
    .slice(0, 6)
    .map((key) => ({
      key,
      label: activityFieldLabels[key] || key,
      before: formatActivityValue(before[key]),
      after: formatActivityValue(after[key]),
    }));
}

function activityActionLabel(action: string): string {
  const labels: Record<string, string> = {
    login: "Вход",
    create: "Создание",
    update: "Изменение",
    move: "Перемещение",
    delete: "Удаление",
    restore: "Восстановление",
    import: "Импорт",
    admin_access: "Доступ администратора",
  };
  return labels[action] || "Действие";
}

type SavedMapLocation = {
  building: BuildingId;
  part: SectionId;
  floor: number;
};

const MAP_LOCATION_STORAGE_KEY = "ngpk-crm-map-location-v1";
const DEFAULT_MAP_LOCATION: SavedMapLocation = {
  building: 1,
  part: "main",
  floor: 1,
};

function readSavedMapLocation(): SavedMapLocation {
  if (typeof window === "undefined") return DEFAULT_MAP_LOCATION;

  try {
    const raw = window.localStorage.getItem(MAP_LOCATION_STORAGE_KEY);
    if (!raw) return DEFAULT_MAP_LOCATION;

    const saved = JSON.parse(raw) as Partial<SavedMapLocation>;
    const building = Number(saved.building) as BuildingId;
    const part = String(saved.part || "main") as SectionId;
    const allowedFloors = getAvailableFloors(building, part);

    if (!allowedFloors.length) return DEFAULT_MAP_LOCATION;

    const requestedFloor = Number(saved.floor);
    const floor = allowedFloors.includes(requestedFloor)
      ? requestedFloor
      : allowedFloors[0];

    return { building, part, floor };
  } catch {
    // Storage may be disabled or contain an old/corrupted value.
    return DEFAULT_MAP_LOCATION;
  }
}

const getPlanDisplayNumber = (mapKey: unknown, fallback: unknown): string => {
  const key = String(mapKey ?? "");
  if (key) {
    for (const entry of floorPlanRegistry) {
      const spec = entry.plan?.rooms.find((candidate) => candidate.key === key);
      if (spec) {
        const displayNumber = spec.displayNumber;
        return displayNumber != null && String(displayNumber).trim()
          ? String(displayNumber).trim()
          : String(spec.number);
      }
    }
  }
  return String(fallback ?? "");
};
const api = async (path: string, method = "GET", body?: any) => {
  const r = await fetch("/api" + path, {
    method,
    headers: { "Content-Type": "application/json" },
    body: body ? JSON.stringify(body) : undefined,
  });
  const d = await r.json();
  if (!r.ok) throw Error(d.error || "Ошибка сервера");
  return d;
};
type PasswordFieldProps = {
  label: string;
  value: string;
  onChange: (value: string) => void;
  placeholder?: string;
  autoComplete?: string;
};

function PasswordField({
  label,
  value,
  onChange,
  placeholder = "Введите пароль",
  autoComplete = "current-password",
}: PasswordFieldProps) {
  const [visible, setVisible] = useState(false);
  return (
    <label className="password-field">
      {label}
      <span className="password-input-wrap">
        <input
          type={visible ? "text" : "password"}
          value={value}
          onChange={(e) => onChange(e.target.value)}
          placeholder={placeholder}
          autoComplete={autoComplete}
          autoCapitalize="none"
          spellCheck={false}
          required
        />
        <button
          type="button"
          className="password-visibility-toggle"
          aria-label={visible ? "Скрыть пароль" : "Показать пароль"}
          aria-pressed={visible}
          onClick={() => setVisible((current) => !current)}
        >
          {visible ? <EyeOff size={18} /> : <Eye size={18} />}
        </button>
      </span>
    </label>
  );
}

type ConfirmationOptions = {
  title: string;
  message: string;
  confirmLabel?: string;
  destructive?: boolean;
};

function groupTicketsByDate(items: SupportTicket[]) {
  const groups = new Map<string, { key: string; label: string; items: SupportTicket[] }>();
  const today = new Date();
  const yesterday = new Date(today);
  yesterday.setDate(yesterday.getDate() - 1);
  const dateKey = (date: Date) => date.getFullYear() + "-" + date.getMonth() + "-" + date.getDate();
  for (const ticket of items) {
    const date = new Date(ticket.created_at);
    if (Number.isNaN(date.getTime())) continue;
    const key = dateKey(date);
    let label = date.toLocaleDateString("ru-RU", { day: "numeric", month: "long", year: "numeric" });
    if (key === dateKey(today)) label = "Сегодня";
    else if (key === dateKey(yesterday)) label = "Вчера";
    if (!groups.has(key)) groups.set(key, { key, label, items: [] });
    groups.get(key)!.items.push(ticket);
  }
  return Array.from(groups.values());
}

function App() {
  const [initialMapLocation] = useState(readSavedMapLocation);
  const [actorName, setActorName] = useState(readSavedDisplayName);
  const [activityRows, setActivityRows] = useState<ActivityEntry[]>([]);
  const [activityTotal, setActivityTotal] = useState(0);
  const [activityStats, setActivityStats] = useState({ total: 0, logins: 0, changes: 0, deletions: 0, admin_access: 0, people: 0 });
  const [activityActors, setActivityActors] = useState<string[]>([]);
  const [activityQuery, setActivityQuery] = useState("");
  const [activityActor, setActivityActor] = useState("");
  const [activityAction, setActivityAction] = useState("");
  const [activityPeriod, setActivityPeriod] = useState("all");
  const [activityLoading, setActivityLoading] = useState(false);
  const [activityError, setActivityError] = useState("");
  const [activityReload, setActivityReload] = useState(0);
  const [activityOffset, setActivityOffset] = useState(0);
  const [roomTicketSummary, setRoomTicketSummary] = useState<Record<number, TicketRoomSummary>>({});
  const [ticketRows, setTicketRows] = useState<SupportTicket[]>([]);
  const [ticketStats, setTicketStats] = useState({ open: 0, urgent: 0, important: 0, completed: 0 });
  const [ticketLoading, setTicketLoading] = useState(false);
  const [ticketError, setTicketError] = useState("");
  const [ticketReload, setTicketReload] = useState(0);
  const [ticketFilter, setTicketFilter] = useState("open");
  const [ticketQuery, setTicketQuery] = useState("");
  const [ticketModalOpen, setTicketModalOpen] = useState(false);
  const [ticketRoom, setTicketRoom] = useState<Item | null>(null);
  const [ticketForm, setTicketForm] = useState({ requesterName: actorName, requesterPhone: "", issue: "" });
  const [ticketSubmitBusy, setTicketSubmitBusy] = useState(false);
  const [ticketSubmitError, setTicketSubmitError] = useState("");
  const [data, setData] = useState<Data | null>(null),
    [section, setSection] = useState("map"),
    [building, setBuilding] = useState<number>(initialMapLocation.building),
    [part, setPart] = useState<string>(initialMapLocation.part),
    [floor, setFloor] = useState<number>(initialMapLocation.floor),
    [room, setRoom] = useState<Item | null>(null),
    [printer, setPrinter] = useState<Item | null>(null),
    [selectedPrinterId, setSelectedPrinterId] = useState<number | null>(null),
    [cartridgeFocusId, setCartridgeFocusId] = useState<number | null>(null),
    [query, setQuery] = useState(""),
    [modelQuery, setModelQuery] = useState(""),
    [toast, setToast] = useState(""),
    [modal, setModal] = useState<any>(null),
    [editing, setEditing] = useState<Item | null>(null),
    [zoom, setZoom] = useState(1),
    [offset, setOffset] = useState({ x: 0, y: 0 });
  const [buildingFilter, setBuildingFilter] = useState("all");
  const [floorFilter, setFloorFilter] = useState("all");
  const [statusFilter, setStatusFilter] = useState("all");
  const [sortBy, setSortBy] = useState("inventory");
  const [sortDirection, setSortDirection] = useState("asc");
  const [compatibilitySearchLoading, setCompatibilitySearchLoading] =
    useState(false);
  const [editMode, setEditMode] = useState(false);
  const [staffLoginOpen, setStaffLoginOpen] = useState(false);
  const [staffLoginPassword, setStaffLoginPassword] = useState("");
  const [staffLoginError, setStaffLoginError] = useState("");
  const [restoreRoomLabelsBusy, setRestoreRoomLabelsBusy] = useState(false);
  const [printersAccessGranted, setPrintersAccessGranted] = useState(false);
  const [passwordBusy, setPasswordBusy] = useState(false);
  const [confirmation, setConfirmation] = useState<ConfirmationOptions | null>(
    null,
  );
  const confirmationResolver = useRef<((approved: boolean) => void) | null>(
    null,
  );
  const [printersTabPasswordOpen, setPrintersTabPasswordOpen] = useState(false);
  const [printersTabPassword, setPrintersTabPassword] = useState("");
  const [printersTabPasswordError, setPrintersTabPasswordError] = useState("");
  const [mapPasswordOpen, setMapPasswordOpen] = useState(false);
  const [mapPassword, setMapPassword] = useState("");
  const [mapPasswordError, setMapPasswordError] = useState("");
  const [printerPasswordOpen, setPrinterPasswordOpen] = useState(false);
  const [printerPassword, setPrinterPassword] = useState("");
  const [printerPasswordError, setPrinterPasswordError] = useState("");
  const [pendingPrinterRoom, setPendingPrinterRoom] = useState<Item | null>(
    null,
  );
  const [roomEditPasswordOpen, setRoomEditPasswordOpen] = useState(false);
  const [roomEditPassword, setRoomEditPassword] = useState("");
  const [roomEditPasswordError, setRoomEditPasswordError] = useState("");
  const [pendingRoomEdit, setPendingRoomEdit] = useState<Item | null>(null);
  const board = useRef<HTMLDivElement>(null),
    drag = useRef<any>(null);
  const refresh = async () => {
    const next = await api("/bootstrap");
    setData(next);
    return next;
  };
  const refreshRoomTicketSummary = async () => {
    const result = await api("/tickets/map-summary");
    const next: Record<number, TicketRoomSummary> = {};
    for (const item of result.items || []) {
      next[Number(item.room_id)] = {
        openCount: Number(item.open_count || 0),
        urgentCount: Number(item.urgent_count || 0),
        importantCount: Number(item.important_count || 0),
      };
    }
    setRoomTicketSummary(next);
    return next;
  };
  useEffect(() => {
    refresh().catch((e) => setToast(e.message));
    api("/auth/admin-status").then((result) => {
      setPrintersAccessGranted(Boolean(result.admin));
      setEditMode(Boolean(result.admin));
    }).catch(() => { setPrintersAccessGranted(false); setEditMode(false); });
    api("/auth/staff-status").then((result) => {
      if (result.authenticated && result.user?.displayName) {
        setActorName(result.user.displayName);
        refreshRoomTicketSummary().catch(() => setRoomTicketSummary({}));
      } else {
        setStaffLoginOpen(true);
      }
    }).catch(() => setStaffLoginOpen(true));
  }, []);
  useEffect(() => {
    const allowed = getAvailableFloors(
      building as BuildingId,
      part as SectionId,
    );
    if (allowed.length === 0) return;
    if (!allowed.includes(floor)) setFloor(allowed[0]);
  }, [building, part, floor]);

  // Keep the map position local to this browser profile; it is never sent to Neon.
  useEffect(() => {
    try {
      const location: SavedMapLocation = {
        building: building as BuildingId,
        part: part as SectionId,
        floor,
      };
      window.localStorage.setItem(
        MAP_LOCATION_STORAGE_KEY,
        JSON.stringify(location),
      );
    } catch {
      // The app remains usable when browser storage is unavailable or full.
    }
  }, [building, part, floor]);
  useEffect(() => {
    if (section !== "activity") return;
    let active = true;
    setActivityLoading(true);
    setActivityError("");
    const params = new URLSearchParams({ limit: "100", offset: String(activityOffset) });
    if (activityQuery.trim()) params.set("q", activityQuery.trim());
    if (activityActor) params.set("actor", activityActor);
    if (activityAction) params.set("action", activityAction);
    if (activityPeriod !== "all") {
      const days = activityPeriod === "today" ? 1 : activityPeriod === "7d" ? 7 : 30;
      const since = new Date();
      if (activityPeriod === "today") since.setHours(0, 0, 0, 0);
      else since.setDate(since.getDate() - days);
      params.set("since", since.toISOString());
    }
    api(`/admin/activity?${params.toString()}`)
      .then((result) => {
        if (!active) return;
        const nextItems = Array.isArray(result.items) ? result.items : [];
        setActivityRows((current) =>
          activityOffset === 0 ? nextItems : [...current, ...nextItems],
        );
        setActivityTotal(Number(result.total || 0));
        if (result.stats) setActivityStats(result.stats);
        if (Array.isArray(result.actors)) setActivityActors(result.actors);
      })
      .catch((error: any) => {
        if (active) setActivityError(error.message || "Не удалось загрузить журнал");
      })
      .finally(() => {
        if (active) setActivityLoading(false);
      });
    return () => { active = false; };
  }, [section, activityReload, activityOffset, activityQuery, activityActor, activityAction, activityPeriod]);

  useEffect(() => {
    if (section !== "tickets") return;
    let active = true;
    setTicketLoading(true);
    setTicketError("");
    api("/admin/tickets?limit=500")
      .then((result) => {
        if (!active) return;
        setTicketRows(Array.isArray(result.items) ? result.items : []);
        if (result.stats) setTicketStats({
          open: Number(result.stats.open || 0),
          urgent: Number(result.stats.urgent || 0),
          important: Number(result.stats.important || 0),
          completed: Number(result.stats.completed || 0),
        });
      })
      .catch((error: any) => {
        if (active) setTicketError(error.message || "Не удалось загрузить заявки");
      })
      .finally(() => { if (active) setTicketLoading(false); });
    return () => { active = false; };
  }, [section, ticketReload]);

  useEffect(() => {
    if (section !== "activity") {
      setActivityOffset(0);
      setActivityRows([]);
    }
  }, [section]);

  useEffect(() => {
    if (selectedPrinterId === null) {
      setCompatibilitySearchLoading(false);
      return;
    }
    setCompatibilitySearchLoading(true);
    const timer = window.setTimeout(
      () => setCompatibilitySearchLoading(false),
      680,
    );
    return () => window.clearTimeout(timer);
  }, [selectedPrinterId]);
  const floors = useMemo(
    () => data?.floors.filter((f) => f.building_id === building) || [],
    [data, building],
  );
  const rooms = useMemo(
    () =>
      data?.rooms.filter(
        (r) =>
          r.building_id === building &&
          r.floor_number === floor &&
          String(r.section_id || "main") ===
            (building === 2 && part === "main" ? "main-2" : part),
      ) || [],
    [data, building, floor, part],
  );
  const roomPrinters = (id: number) =>
    data?.printers.filter((p) => p.room_id === id) || [];
  const located = useMemo(
    () => data?.printers.find((p) => p.id === printer?.id),
    [data, printer],
  );
  const say = (s: string) => {
    setToast(s);
    setTimeout(() => setToast(""), 2600);
  };
  const askConfirmation = (options: ConfirmationOptions) =>
    new Promise<boolean>((resolve) => {
      confirmationResolver.current = resolve;
      setConfirmation(options);
    });
  const settleConfirmation = (approved: boolean) => {
    setConfirmation(null);
    const resolve = confirmationResolver.current;
    confirmationResolver.current = null;
    resolve?.(approved);
  };

  const loginWithName = async (path: string, password: string) => {
    const displayName = normalizeDisplayName(actorName);
    if (!displayName) {
      throw new Error("Укажите ФИО для журнала.");
    }
    await api(path, "POST", { password, displayName });
    setActorName(displayName);
    if (
      path.endsWith("/verify-edit-password") ||
      path.endsWith("/verify-add-password")
    ) {
      // A new editor login replaces any previous owner session in this browser.
      setPrintersAccessGranted(false);
      setEditMode(false);
    }
    try {
      window.localStorage.setItem(DISPLAY_NAME_STORAGE_KEY, displayName);
    } catch {
      // The current session still has the name even if browser storage is unavailable.
    }
    return displayName;
  };
  const submitStaffLogin = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    setStaffLoginError("");
    setPasswordBusy(true);
    try {
      const displayName = normalizeDisplayName(actorName);
      if (!displayName) throw new Error("Укажите ФИО сотрудника.");
      await api("/auth/staff-login", "POST", { displayName, password: staffLoginPassword });
      setActorName(displayName);
      try { window.localStorage.setItem(DISPLAY_NAME_STORAGE_KEY, displayName); } catch {}
      setStaffLoginPassword("");
      setStaffLoginOpen(false);
      await refreshRoomTicketSummary().catch(() => setRoomTicketSummary({}));
      say("Вход выполнен. Сеанс действует 24 часа.");
    } catch (error: any) {
      setStaffLoginError(error.message || "Не удалось выполнить вход");
      setStaffLoginPassword("");
    } finally {
      setPasswordBusy(false);
    }
  };
  const requestPrintersAccess = () => {
    if (printersAccessGranted) {
      setSection("printers");
      return;
    }
    setPrintersTabPassword("");
    setPrintersTabPasswordError("");
    setPrintersTabPasswordOpen(true);
  };
  const jump = (p: Item) => {
    if (!p.room_id) {
      requestPrintersAccess();
      setQuery(p.inventory || p.inventory_number || "");
      say("Местоположение не указано; открыл устройство в списке принтеров");
      return;
    }
    const r = data!.rooms.find((x) => x.id === p.room_id)!;
    setBuilding(r.building_id);
    setPart(
      r.section_id === "upm"
        ? "upm"
        : r.section_id === "workshops"
          ? "workshops"
          : "main",
    );
    setFloor(r.floor_number);
    setRoom(r);
    setPrinter(data!.printers.find((x) => x.id === p.id) || p);
    setSection("map");
    setZoom(1);
    setOffset({ x: 0, y: 0 });
  };
  const submit = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    const payload = Object.fromEntries(f.entries()) as any;
    try {
      if (modal === "model") {
        await api(
          "/models" + (editing ? "/" + editing.id : ""),
          editing ? "PUT" : "POST",
          payload,
        );
      } else if (modal === "room") {
        if (
          !(await askConfirmation({
            title: "Сохранить изменения помещения?",
            message:
              "Будут обновлены отображаемый номер и название выбранного помещения.",
            confirmLabel: "Сохранить изменения",
          }))
        )
          return;
        await api("/rooms/" + (editing as Item).id, "PATCH", {
          name: payload.name,
          displayNumber: payload.displayNumber,
        });
      }
      await refresh();
      setModal(null);
      setEditing(null);
      say("Изменения сохранены");
    } catch (err: any) {
      say(err.message);
    }
  };
  const remove = async (type: string, item: Item) => {
    if (
      !(await askConfirmation({
        title: "Удалить запись?",
        message: "Запись будет удалена без возможности восстановления.",
        confirmLabel: "Удалить",
        destructive: true,
      }))
    )
      return;
    try {
      const route =
        type === "models"
          ? `/catalog/models/${item.id}`
          : `/${type}/${item.id}`;
      await api(route, "DELETE");
      setRoom(null);
      setPrinter(null);
      await refresh();
      say("Запись удалена");
    } catch (e: any) {
      say(e.message);
    }
  };
  const detach = async (p: Item) => {
    if (
      !(await askConfirmation({
        title: "Отвязать принтер от помещения?",
        message: `Принтер ${p.inventory || "без инвентарного номера"} будет снят с этого помещения. Сам принтер и его данные сохранятся.`,
        confirmLabel: "Отвязать",
        destructive: true,
      }))
    )
      return;
    try {
      await api("/printers/" + p.id + "/location", "PATCH", { roomId: null });
      setPrinter(null);
      await refresh();
      say("Принтер отвязан от помещения");
    } catch (e: any) {
      say(e.message);
    }
  };
  const printerSaved = async (result: {
    id: number;
    roomId: number | null;
  }) => {
    const next = await refresh();
    const updated = next.printers.find((p: Item) => p.id === result.id);
    if (section === "map" && result.roomId) {
      const destination = next.rooms.find((r: Item) => r.id === result.roomId);
      if (destination) {
        setBuilding(destination.building_id);
        setFloor(destination.floor_number);
        setRoom(destination);
      }
    }
    if (section === "map" && updated) setPrinter(updated);
    else setPrinter(null);
    setModal(null);
    setEditing(null);
    say("Принтер сохранён");
  };
  const roomById = useMemo(
    () => new Map((data?.rooms || []).map((r) => [Number(r.id), r] as const)),
    [data],
  );
  const getPrinterLocation = (p: Item) => {
    if (!p.room_id) return null;
    const linkedRoom = roomById.get(Number(p.room_id));
    const buildingInfo = data?.buildings.find(
      (b) => Number(b.id) === Number(p.building_id ?? linkedRoom?.building_id),
    );
    const buildingLabel =
      buildingInfo?.name ||
      `Корпус ${p.building_id ?? linkedRoom?.building_id}`;
    const sectionLabel =
      linkedRoom?.section_id === "upm"
        ? "УПМ"
        : linkedRoom?.section_id === "workshops"
          ? "Мастерские"
          : "";
    const floorNumber = p.floor_number ?? linkedRoom?.floor_number;
    const roomNumber = getPlanDisplayNumber(
      p.room_map_key ?? linkedRoom?.map_key,
      p.room_number ?? linkedRoom?.number,
    );
    return {
      primary: [
        buildingLabel,
        sectionLabel,
        floorNumber != null ? `${floorNumber} этаж` : "",
        roomNumber ? `№ ${roomNumber}` : "",
      ]
        .filter(Boolean)
        .join(" · "),
      secondary: linkedRoom?.name || p.room_name || "Помещение",
    };
  };
  const availableFloors = Array.from(
    new Set(
      (data?.floors || [])
        .filter(
          (f) =>
            buildingFilter === "all" ||
            (buildingFilter !== "unassigned" &&
              Number(f.building_id) === Number(buildingFilter)),
        )
        .map((f) => String(f.number)),
    ),
  ).sort((a, b) => Number(a) - Number(b));
  const filteredPrinters = (data?.printers || [])
    .filter((p) => {
      const linkedRoom = p.room_id ? roomById.get(Number(p.room_id)) : null;
      if (buildingFilter === "unassigned" && p.room_id) return false;
      if (
        buildingFilter !== "all" &&
        buildingFilter !== "unassigned" &&
        Number(p.building_id) !== Number(buildingFilter)
      )
        return false;
      if (
        floorFilter !== "all" &&
        String(p.floor_number ?? linkedRoom?.floor_number ?? "") !== floorFilter
      )
        return false;
      if (
        statusFilter !== "all" &&
        String(p.status || "Не указано") !== statusFilter
      )
        return false;
      if (cartridgeFocusId !== null) {
        const compatibleForModel = (data?.compatibility || []).some(
          (link) =>
            Number(link.cartridge_id) === Number(cartridgeFocusId) &&
            Number(link.printer_model_id) === Number(p.model_id),
        );
        if (
          Number(p.cartridge_id) !== Number(cartridgeFocusId) &&
          !compatibleForModel
        )
          return false;
      }
      const location = getPrinterLocation(p);
      const searchable = [
        p.inventory,
        p.serial_number,
        p.brand,
        p.model_name,
        p.status,
        p.cartridge_name,
        p.cartridge_article_number,
        p.responsible,
        p.note,
        linkedRoom?.name,
        location?.primary,
        location?.secondary,
      ]
        .filter(Boolean)
        .join(" ")
        .toLocaleLowerCase("ru");
      return (
        !query.trim() ||
        searchable.includes(query.trim().toLocaleLowerCase("ru"))
      );
    })
    .sort((a, b) => {
      const locationA = getPrinterLocation(a)?.primary || "Без помещения";
      const locationB = getPrinterLocation(b)?.primary || "Без помещения";
      const values: Record<string, (item: Item) => string> = {
        inventory: (item) => String(item.inventory || ""),
        model: (item) => `${item.brand || ""} ${item.model_name || ""}`,
        location: (item) =>
          getPrinterLocation(item)?.primary || "Без помещения",
        status: (item) => String(item.status || "Не указано"),
      };
      const valueA =
        sortBy === "location" ? locationA : values[sortBy]?.(a) || "";
      const valueB =
        sortBy === "location" ? locationB : values[sortBy]?.(b) || "";
      const result = valueA.localeCompare(valueB, "ru", {
        numeric: true,
        sensitivity: "base",
      });
      return sortDirection === "desc" ? -result : result;
    });
  const printerCounts = {
    total: data?.printers.length || 0,
    working: data?.printers.filter((p) => p.status === "Работает").length || 0,
    attention:
      data?.printers.filter((p) => p.status === "Требует внимания").length || 0,
    broken:
      data?.printers.filter((p) => p.status === "Не работает").length || 0,
    unassigned: data?.printers.filter((p) => !p.room_id).length || 0,
  };
  const selectedPrinter =
    data?.printers.find((p) => Number(p.id) === Number(selectedPrinterId)) ||
    null;
  const selectedPrinterModel = selectedPrinter
    ? data?.models.find(
        (m) => Number(m.id) === Number(selectedPrinter.model_id),
      )
    : null;
  const selectedModelCompatibility = selectedPrinter
    ? (data?.compatibility || []).filter(
        (link) =>
          Number(link.printer_model_id) === Number(selectedPrinter.model_id),
      )
    : [];
  const selectedCompatibleCartridges = selectedModelCompatibility
    .map((link) => ({
      link,
      cartridge: data?.cartridges.find(
        (c) => Number(c.id) === Number(link.cartridge_id),
      ),
    }))
    .filter((entry): entry is { link: Item; cartridge: Item } =>
      Boolean(entry.cartridge),
    );
  const selectedInstalledCartridge = selectedPrinter
    ? data?.cartridges.find(
        (c) => Number(c.id) === Number(selectedPrinter.cartridge_id),
      )
    : null;
  const selectedInstalledCartridgeLabel = selectedInstalledCartridge
    ? (() => {
        const brand = String(
          selectedInstalledCartridge.manufacturer ||
            selectedInstalledCartridge.brand ||
            "",
        ).trim();
        const rawName = String(
          selectedInstalledCartridge.name ||
            selectedInstalledCartridge.model ||
            "",
        ).trim();
        const name =
          brand &&
          rawName
            .toLocaleLowerCase("ru")
            .startsWith(brand.toLocaleLowerCase("ru") + " ")
            ? rawName.slice(brand.length).trim()
            : rawName;
        return [
          brand,
          name,
          selectedInstalledCartridge.article_number
            ? `· ${selectedInstalledCartridge.article_number}`
            : "",
        ]
          .filter(Boolean)
          .join(" ");
      })()
    : "";
  const selectedPrinterBrand = String(
    selectedPrinter?.brand || selectedPrinterModel?.brand || "",
  ).trim();
  const selectedPrinterModelName = String(
    selectedPrinter?.model_name || selectedPrinterModel?.model || "",
  ).trim();
  const modelAlreadyIncludesBrand =
    selectedPrinterBrand &&
    selectedPrinterModelName
      .toLocaleLowerCase("ru")
      .startsWith(selectedPrinterBrand.toLocaleLowerCase("ru") + " ");
  const selectedPrinterDisplayName = modelAlreadyIncludesBrand
    ? selectedPrinterModelName
    : [selectedPrinterBrand, selectedPrinterModelName]
        .filter(Boolean)
        .join(" ")
        .trim();
  const selectedCompatibleCartridgeIds = new Set(
    selectedModelCompatibility.map((link) => Number(link.cartridge_id)),
  );
  // Search priority: use the installed cartridge when it is assigned; otherwise
  // fall back to printers registered with the exact same catalog model.
  const hasSelectedCartridge = Boolean(selectedInstalledCartridge);
  const sameCartridgePrinterIds = new Set(
    hasSelectedCartridge && selectedPrinter?.cartridge_id
      ? (data?.printers || [])
          .filter(
            (p) =>
              Number(p.id) !== Number(selectedPrinter.id) &&
              Number(p.cartridge_id) === Number(selectedPrinter.cartridge_id),
          )
          .map((p) => Number(p.id))
      : [],
  );
  const compatibleCartridgePrinterIds = new Set(
    hasSelectedCartridge
      ? (data?.printers || [])
          .filter(
            (p) =>
              Number(p.id) !== Number(selectedPrinter?.id) &&
              p.cartridge_id &&
              selectedCompatibleCartridgeIds.has(Number(p.cartridge_id)) &&
              !sameCartridgePrinterIds.has(Number(p.id)),
          )
          .map((p) => Number(p.id))
      : [],
  );
  const sameModelPrinterIds = new Set(
    !hasSelectedCartridge && selectedPrinter?.model_id
      ? (data?.printers || [])
          .filter(
            (p) =>
              Number(p.id) !== Number(selectedPrinter.id) &&
              Number(p.model_id) === Number(selectedPrinter.model_id),
          )
          .map((p) => Number(p.id))
      : [],
  );
  const filtersAreActive = Boolean(
    query.trim() ||
    buildingFilter !== "all" ||
    floorFilter !== "all" ||
    statusFilter !== "all" ||
    cartridgeFocusId !== null,
  );
  const resetPrinterFilters = () => {
    setQuery("");
    setBuildingFilter("all");
    setFloorFilter("all");
    setStatusFilter("all");
    setCartridgeFocusId(null);
    setSelectedPrinterId(null);
  };
  if (!data) return <div className="loading">Загружаем карту учреждения…</div>;
  const roomRects: any[] = rooms.map((r, i) => {
    const variation = (building * 7 + floor * 3 + i) % 4;
    const w = [200, 220, 180, 210][variation],
      h = [160, 145, 185, 155][variation];
    let x, y;
    if (i < 5) {
      x = 130 + i * 230;
      y = 94 - (i % 2) * 18;
    } else {
      x = 130 + (9 - i) * 230;
      y = 570 + (i % 2) * 18;
    }
    return { ...r, x, y, w, h, side: i < 5 ? "top" : "bottom" };
  });
  const startDrag = (e: React.PointerEvent) => {
    drag.current = { x: e.clientX - offset.x, y: e.clientY - offset.y };
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
  };
  const moveDrag = (e: React.PointerEvent) => {
    if (drag.current)
      setOffset({
        x: e.clientX - drag.current.x,
        y: e.clientY - drag.current.y,
      });
  };
  const openTicketForm = (targetRoom: Item) => {
    setTicketRoom(targetRoom);
    setTicketForm({ requesterName: actorName, requesterPhone: "", issue: "" });
    setTicketSubmitError("");
    setTicketModalOpen(true);
  };

  const submitSupportTicket = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (!ticketRoom || ticketSubmitBusy) return;
    setTicketSubmitBusy(true);
    setTicketSubmitError("");
    try {
      await api("/tickets", "POST", {
        roomId: ticketRoom.id,
        requesterName: ticketForm.requesterName,
        requesterPhone: ticketForm.requesterPhone,
        issue: ticketForm.issue,
      });
      setTicketModalOpen(false);
      setTicketRoom(null);
      setTicketForm({ requesterName: actorName, requesterPhone: "", issue: "" });
      await refreshRoomTicketSummary();
      say("Заявка отправлена");
    } catch (error: any) {
      setTicketSubmitError(error.message || "Не удалось отправить заявку");
    } finally {
      setTicketSubmitBusy(false);
    }
  };

  const updateSupportTicket = async (ticket: SupportTicket, patch: Record<string, any>) => {
    try {
      await api("/admin/tickets/" + ticket.id, "PATCH", patch);
      setTicketReload((value) => value + 1);
      await refreshRoomTicketSummary().catch(() => undefined);
      say("Заявка обновлена");
    } catch (error: any) {
      say(error.message || "Не удалось обновить заявку");
    }
  };

  const visibleSupportTickets = ticketRows.filter((ticket) => {
    if (ticketFilter === "open" && ticket.status !== "open") return false;
    if (ticketFilter === "completed" && ticket.status !== "completed") return false;
    if (ticketFilter === "urgent" && !ticket.is_urgent) return false;
    if (ticketFilter === "important" && !ticket.is_important) return false;
    const term = ticketQuery.trim().toLocaleLowerCase("ru-RU");
    if (term && ![ticket.requester_name, ticket.requester_phone, ticket.issue, ticket.room_label, ticket.created_by_name]
      .some((value) => String(value || "").toLocaleLowerCase("ru-RU").includes(term))) return false;
    return true;
  });

  const requestRoomEdit = (targetRoom: Item) => {
    // Room number/name edits are ordinary staff work; the 24-hour staff
    // session is enforced by the API, without requesting admin access.
    setEditing(targetRoom);
    setModal("room");
  };

  const requestNewPrinter = (targetRoom: Item | null = null) => {
    // Registering a printer in a room only requires the normal staff sign-in.
    setRoom(targetRoom);
    setEditing(null);
    setModal("printer");
  };

  return (
    <div className="app">
      {staffLoginOpen && (
        <div className="modal-backdrop map-password-backdrop">
          <form className="modal map-password-modal" onSubmit={submitStaffLogin}>
            <div className="modal-head">
              <div>
                <div className="eyebrow">ВХОД В СИСТЕМУ</div>
                <h2>Представьтесь, пожалуйста</h2>
              </div>
            </div>
            <p className="password-explainer">
              Укажите ФИО и общий пароль сотрудника. Вход сохранится на 24 часа.
            </p>
            <ActivityNameField value={actorName} onChange={setActorName} />
            <PasswordField
              label="Общий пароль"
              value={staffLoginPassword}
              onChange={setStaffLoginPassword}
              placeholder="Введите пароль"
            />
            {staffLoginError && <p className="form-error" role="alert">{staffLoginError}</p>}
            <div className="modal-actions">
              <button className="primary-btn" type="submit" disabled={passwordBusy}>
                <Check size={15} />
                {passwordBusy ? "Проверяем…" : "Войти"}
              </button>
            </div>
          </form>
        </div>
      )}
      <header className="topbar">
        <div className="brand" aria-label="НГПК">
          <img className="brandmark" src="/ngpk-logo.webp" alt="Логотип НГПК" />
          <span className="brand-name">НГПК</span>
        </div>
        <div className="nav">
          {[
            ["map", "Карта", MapIcon],
            ["printers", "Принтеры", Printer],
            ...(printersAccessGranted ? [["activity", "Журнал", ClipboardList], ["tickets", "Заявки", MessageSquare]] : []),
          ].map(([id, label, Icon]: any) => (
            <button
              key={id}
              className={"navitem " + (section === id ? "active" : "")}
              aria-current={section === id ? "page" : undefined}
              onClick={() => {
                if (id === "printers") requestPrintersAccess();
                else setSection(id);
                setRoom(null);
                setPrinter(null);
                setSelectedPrinterId(null);
                setCartridgeFocusId(null);
              }}
            >
              <Icon size={16} />
              {label}
            </button>
          ))}
        </div>
        <div className="headright">
          <span className="saved">
            <span />
            Данные сохранены
          </span>
        </div>
      </header>
      {section === "activity" && (
        <main className="content-page activity-page">
          <div className="activity-page-heading">
            <div>
              <div className="eyebrow">КОНТРОЛЬ ИСТОРИИ ИЗМЕНЕНИЙ</div>
              <h1>Журнал действий</h1>
              <p>История входов и операций сотрудников. Данные доступны только администраторам.</p>
            </div>
            <div className="activity-heading-actions">
              <button
                type="button"
                className="secondary-btn activity-export"
                onClick={async () => {
                  try {
                    const exportRows: ActivityEntry[] = [];
                    for (let offset = 0; offset < activityTotal; offset += 200) {
                      const params = new URLSearchParams({ limit: "200", offset: String(offset) });
                      if (activityQuery.trim()) params.set("q", activityQuery.trim());
                      if (activityActor) params.set("actor", activityActor);
                      if (activityAction) params.set("action", activityAction);
                      if (activityPeriod !== "all") {
                        const since = new Date();
                        if (activityPeriod === "today") since.setHours(0, 0, 0, 0);
                        else since.setDate(since.getDate() - (activityPeriod === "7d" ? 7 : 30));
                        params.set("since", since.toISOString());
                      }
                      const page = await api(`/admin/activity?${params.toString()}`);
                      exportRows.push(...(Array.isArray(page.items) ? page.items : []));
                    }
                    const headers = ["Дата и время","Сотрудник","Роль","Действие","Объект","ID объекта","Описание"];
                    const rows = exportRows.map((entry) => [
                      new Date(entry.created_at).toLocaleString("ru-RU"),
                      entry.actor_name, entry.actor_role, activityActionLabel(entry.action),
                      entry.entity_type, entry.entity_id, entry.summary,
                    ]);
                    const csv = [headers, ...rows].map((row) => row.map((value) => `"${String(value ?? "").replace(/"/g, '""')}"`).join(";")).join("\r\n");
                    const url = URL.createObjectURL(new Blob(["\uFEFF" + csv], { type: "text/csv;charset=utf-8" }));
                    const link = document.createElement("a");
                    link.href = url; link.download = "ngpk-audit-log.csv"; link.click();
                    URL.revokeObjectURL(url);
                  } catch (error: any) {
                    setActivityError(error.message || "Не удалось экспортировать журнал");
                  }
                }}
                disabled={!activityRows.length}
              >
                Экспорт CSV
              </button>
              <button
                type="button"
                className="secondary-btn activity-refresh"
                onClick={() => { setActivityOffset(0); setActivityRows([]); setActivityReload((value) => value + 1); }}
                disabled={activityLoading}
              >
                {activityLoading ? "Обновляем…" : "Обновить"}
              </button>
            </div>
          </div>

          <section className="activity-stats" aria-label="Сводка событий">
            <div className="activity-stat activity-stat-total"><span>Всего событий</span><strong>{activityStats.total.toLocaleString("ru-RU")}</strong><small>За выбранный период</small></div>
            <div className="activity-stat"><span>Входы</span><strong>{activityStats.logins.toLocaleString("ru-RU")}</strong><small>Авторизации сотрудников</small></div>
            <div className="activity-stat"><span>Изменения</span><strong>{activityStats.changes.toLocaleString("ru-RU")}</strong><small>Создание, правки, импорт</small></div>
            <div className="activity-stat"><span>Удаления</span><strong>{activityStats.deletions.toLocaleString("ru-RU")}</strong><small>Удалённые объекты</small></div>
            <div className="activity-stat"><span>Админ-доступ</span><strong>{activityStats.admin_access.toLocaleString("ru-RU")}</strong><small>Открытие защищённых разделов</small></div>
            <div className="activity-stat"><span>Сотрудники</span><strong>{activityStats.people.toLocaleString("ru-RU")}</strong><small>Уникальных авторов</small></div>
          </section>

          <section className="activity-filter-panel" aria-label="Фильтры журнала">
            <label className="activity-search-wrap">
              <Search size={17} />
              <input
                className="activity-filter-input"
                value={activityQuery}
                onChange={(event) => { setActivityQuery(event.target.value); setActivityOffset(0); setActivityRows([]); }}
                placeholder="Поиск по сотруднику, объекту или описанию…"
              />
              {activityQuery && <button type="button" className="activity-clear-search" onClick={() => { setActivityQuery(""); setActivityOffset(0); setActivityRows([]); }} aria-label="Очистить поиск"><X size={15} /></button>}
            </label>
            <label className="activity-filter-field">
              <span>Сотрудник</span>
              <select value={activityActor} onChange={(event) => { setActivityActor(event.target.value); setActivityOffset(0); setActivityRows([]); }}>
                <option value="">Все сотрудники</option>
                {activityActors.map((actor) => <option key={actor} value={actor}>{actor}</option>)}
              </select>
            </label>
            <label className="activity-filter-field">
              <span>Тип события</span>
              <select value={activityAction} onChange={(event) => { setActivityAction(event.target.value); setActivityOffset(0); setActivityRows([]); }}>
                <option value="">Все события</option>
                <option value="login">Входы</option>
                <option value="admin_access">Доступ администратора</option>
                <option value="create">Создание</option>
                <option value="update">Изменения</option>
                <option value="move">Перемещения</option>
                <option value="delete">Удаления</option>
                <option value="restore">Восстановления</option>
                <option value="import">Импорт</option>
              </select>
            </label>
            <label className="activity-filter-field activity-period-field">
              <span>Период</span>
              <select value={activityPeriod} onChange={(event) => { setActivityPeriod(event.target.value); setActivityOffset(0); setActivityRows([]); }}>
                <option value="all">За всё время</option>
                <option value="today">Сегодня</option>
                <option value="7d">Последние 7 дней</option>
                <option value="30d">Последние 30 дней</option>
              </select>
            </label>
            {(activityQuery || activityActor || activityAction || activityPeriod !== "all") && (
              <button type="button" className="activity-reset-filters" onClick={() => {
                setActivityQuery(""); setActivityActor(""); setActivityAction(""); setActivityPeriod("all");
                setActivityOffset(0); setActivityRows([]);
              }}>Сбросить фильтры</button>
            )}
          </section>

          {activityError && <p className="form-error" role="alert">{activityError}</p>}
          <div className="activity-results-heading">
            <div><strong>Последние события</strong><span>{activityTotal.toLocaleString("ru-RU")} найдено</span></div>
            <small>Сначала новые</small>
          </div>
          {activityLoading && activityOffset === 0 && !activityRows.length ? (
            <div className="activity-empty">Загружаем журнал действий…</div>
          ) : activityRows.length ? (
            <>
              <div className="activity-list">
                {activityRows.map((entry) => {
                  const changes = getActivityChanges(entry);
                  const date = new Date(entry.created_at);
                  const isLogin = entry.action === "login";
                  const initials = entry.actor_name.trim().split(/\\s+/).slice(0, 2).map((part) => part[0] || "").join("").toLocaleUpperCase("ru-RU");
                  return (
                    <article className={`activity-card activity-card-${entry.action}`} key={entry.id}>
                      <div className="activity-card-top">
                        <div className="activity-avatar" aria-hidden="true">{initials || "?"}</div>
                        <div className="activity-actor">
                          <strong>{entry.actor_name}</strong>
                          <span>{entry.actor_role === "owner" ? "Владелец" : "Сотрудник"}</span>
                        </div>
                        <div className={`activity-action activity-action-${entry.action}`}>{activityActionLabel(entry.action)}</div>
                        <time dateTime={date.toISOString()}>
                          {date.toLocaleDateString("ru-RU", { day: "2-digit", month: "short", year: "numeric" })}
                          <span>{date.toLocaleTimeString("ru-RU", { hour: "2-digit", minute: "2-digit" })}</span>
                        </time>
                      </div>
                      <div className="activity-event-body">
                        <div className="activity-summary">{entry.summary || "Выполнено действие"}</div>
                        {!isLogin && entry.entity_type !== "session" && (
                          <div className="activity-entity-id">{entry.entity_type} {entry.entity_id ? `· №${entry.entity_id}` : ""}</div>
                        )}
                      </div>
                      {changes.length > 0 && (
                        <div className="activity-changes">
                          {changes.map((change) => (
                            <div className="activity-change" key={change.key}>
                              <span>{change.label}</span>
                              <div><del>{change.before || "—"}</del><span className="activity-change-arrow">→</span><strong>{change.after || "—"}</strong></div>
                            </div>
                          ))}
                        </div>
                      )}
                      <details className="activity-details">
                        <summary>Подробности события</summary>
                        <div className="activity-detail-grid">
                          <div><span>Дата и время</span><strong>{date.toLocaleString("ru-RU")}</strong></div>
                          <div><span>Сотрудник</span><strong>{entry.actor_name}</strong></div>
                          <div><span>Тип объекта</span><strong>{entry.entity_type}</strong></div>
                          <div><span>Идентификатор</span><strong>{entry.entity_id || "—"}</strong></div>
                          <div><span>Запрос</span><strong>{entry.request_method || "—"} {entry.request_path || ""}</strong></div>
                        </div>
                        {(entry.before_data || entry.after_data || Object.keys(entry.request_data || {}).length > 0) && (
                          <div className="activity-json-grid">
                            {entry.before_data && <div><span>Состояние до</span><pre>{JSON.stringify(entry.before_data, null, 2)}</pre></div>}
                            {entry.after_data && <div><span>Состояние после</span><pre>{JSON.stringify(entry.after_data, null, 2)}</pre></div>}
                            {Object.keys(entry.request_data || {}).length > 0 && <div><span>Параметры операции</span><pre>{JSON.stringify(entry.request_data, null, 2)}</pre></div>}
                          </div>
                        )}
                      </details>
                    </article>
                  );
                })}
              </div>
              <div className="activity-count">Показано {activityRows.length.toLocaleString("ru-RU")} из {activityTotal.toLocaleString("ru-RU")} событий</div>
              {activityRows.length < activityTotal && (
                <div className="activity-load-more-wrap">
                  <button type="button" className="secondary-btn activity-load-more" onClick={() => setActivityOffset((value) => value + 100)} disabled={activityLoading}>
                    {activityLoading ? "Загружаем…" : "Показать ещё"}
                  </button>
                </div>
              )}
            </>
          ) : (
            <div className="activity-empty">
              {activityError ? "Не удалось получить события." : "По выбранным условиям событий не найдено. Измените фильтры или сбросьте поиск."}
            </div>
          )}
        </main>
      )}
      {section === "tickets" && (
        <main className="content-page tickets-page">
          <div className="tickets-page-heading">
            <div>
              <div className="eyebrow">ОБРАЩЕНИЯ СОТРУДНИКОВ</div>
              <h1>Заявки</h1>
              <p>Проблемы и вопросы по кабинетам. Новые обращения находятся сверху.</p>
            </div>
            <button type="button" className="secondary-btn" onClick={() => setTicketReload((value) => value + 1)} disabled={ticketLoading}>
              {ticketLoading ? "Обновляем…" : "Обновить"}
            </button>
          </div>

          <section className="ticket-stats" aria-label="Сводка заявок">
            <div className="ticket-stat"><span>Открытые</span><strong>{ticketStats.open.toLocaleString("ru-RU")}</strong></div>
            <div className="ticket-stat urgent"><span>Срочные</span><strong>{ticketStats.urgent.toLocaleString("ru-RU")}</strong></div>
            <div className="ticket-stat important"><span>Важные</span><strong>{ticketStats.important.toLocaleString("ru-RU")}</strong></div>
            <div className="ticket-stat completed"><span>Выполненные</span><strong>{ticketStats.completed.toLocaleString("ru-RU")}</strong></div>
          </section>

          <section className="ticket-toolbar">
            <label className="ticket-search">
              <Search size={16}/>
              <input value={ticketQuery} onChange={(event) => setTicketQuery(event.target.value)} placeholder="Поиск по ФИО, кабинету, телефону или проблеме"/>
              {ticketQuery && <button type="button" onClick={() => setTicketQuery("")} aria-label="Очистить поиск"><X size={14}/></button>}
            </label>
            <div className="ticket-filter-tabs" role="group" aria-label="Фильтр заявок">
              {[
                ["open", "Новые"],
                ["urgent", "Срочные"],
                ["important", "Важные"],
                ["completed", "Выполненные"],
                ["all", "Все"],
              ].map(([value, label]) => (
                <button key={value} type="button" className={ticketFilter === value ? "active" : ""} onClick={() => setTicketFilter(value)}>
                  {label}
                </button>
              ))}
            </div>
          </section>

          {ticketError && <p className="form-error" role="alert">{ticketError}</p>}
          {ticketLoading && !ticketRows.length ? (
            <div className="ticket-empty">Загружаем заявки…</div>
          ) : visibleSupportTickets.length ? (
            <div className="ticket-day-list">
              {groupTicketsByDate(visibleSupportTickets).map((group) => (
                <section className="ticket-day-group" key={group.key}>
                  <div className="ticket-day-heading"><span>{group.label}</span><small>{group.items.length} {group.items.length === 1 ? "заявка" : group.items.length < 5 ? "заявки" : "заявок"}</small></div>
                  {group.items.map((ticket) => (
                    <article className={`support-ticket-card ${ticket.status === "completed" ? "is-completed" : ""} ${ticket.is_urgent ? "is-urgent" : ticket.is_important ? "is-important" : ""}`} key={ticket.id}>
                      <div className="support-ticket-main">
                        <div className="support-ticket-topline">
                          <span className="support-ticket-id">Заявка №{ticket.id}</span>
                          <time dateTime={ticket.created_at}>{new Date(ticket.created_at).toLocaleTimeString("ru-RU", { hour: "2-digit", minute: "2-digit" })}</time>
                          {ticket.status === "completed" && <span className="ticket-status-completed"><CheckCircle2 size={13}/> Выполнена</span>}
                        </div>
                        <h3>{ticket.room_label || "Кабинет не указан"}</h3>
                        <div className="support-ticket-requester">
                          <b>{ticket.requester_name}</b>
                          <a href={`tel:${ticket.requester_phone.replace(/[^+\d]/g, "")}`}>{ticket.requester_phone}</a>
                        </div>
                        <p className="support-ticket-issue">{ticket.issue}</p>
                        {ticket.created_by_name && ticket.created_by_name !== ticket.requester_name && (
                          <small className="support-ticket-created-by">Заявку внёс(ла): {ticket.created_by_name}</small>
                        )}
                        {ticket.completed_at && (
                          <small className="support-ticket-completed-by">
                            Выполнена {new Date(ticket.completed_at).toLocaleString("ru-RU")}{ticket.completed_by ? " · " + ticket.completed_by : ""}
                          </small>
                        )}
                      </div>
                      <div className="support-ticket-actions">
                        <button type="button" className={ticket.is_urgent ? "ticket-flag active urgent" : "ticket-flag"} onClick={() => updateSupportTicket(ticket, { isUrgent: !ticket.is_urgent })}>
                          <AlertTriangle size={14}/> Срочная
                        </button>
                        <button type="button" className={ticket.is_important ? "ticket-flag active important" : "ticket-flag"} onClick={() => updateSupportTicket(ticket, { isImportant: !ticket.is_important })}>
                          <Flag size={14}/> Важная
                        </button>
                        <button type="button" className={ticket.status === "completed" ? "ticket-complete-btn secondary" : "ticket-complete-btn"} onClick={() => updateSupportTicket(ticket, { status: ticket.status === "completed" ? "open" : "completed" })}>
                          <CheckCircle2 size={14}/> {ticket.status === "completed" ? "Вернуть в работу" : "Выполнена"}
                        </button>
                      </div>
                    </article>
                  ))}
                </section>
              ))}
            </div>
          ) : (
            <div className="ticket-empty">
              {ticketError ? "Не удалось загрузить заявки." : "Заявок по выбранному фильтру нет."}
            </div>
          )}
          {ticketRows.length >= 500 && <div className="ticket-list-note">Показаны последние 500 заявок. Для полной истории используйте поиск и фильтры.</div>}
        </main>
      )}
      {section === "map" && (
        <MapView
          data={data}
          building={building}
          floor={floor}
          part={part}
          setPart={setPart}
          setBuilding={setBuilding}
          setFloor={setFloor}
          room={room}
          setRoom={setRoom}
          printer={printer}
          setPrinter={setPrinter}
          editMode={editMode}
          setEditMode={setEditMode}
          onRequestMapManagement={() => {
            setMapPassword("");
            setMapPasswordError("");
            setMapPasswordOpen(true);
          }}
          restoreRoomLabelsBusy={restoreRoomLabelsBusy}
          onRestoreRoomLabels={async () => {
            if (restoreRoomLabelsBusy) return;
            const approved = await askConfirmation({
              title: "Восстановить исходные названия и номера кабинетов?",
              message:
                "Названия и отображаемые номера помещений будут возвращены к значениям исходных планов этажей. Перед изменением в Neon создастся резервная копия таблицы помещений. Принтеры, их расположение, доступность помещений и история не изменятся.",
              confirmLabel: "Восстановить",
              destructive: true,
            });
            if (!approved) return;
            setRestoreRoomLabelsBusy(true);
            try {
              const result = await api("/admin/restore-room-labels", "POST", {});
              await refresh();
              setRoom(null);
              setPrinter(null);
              setSelectedPrinterId(null);
              say(
                result.missing
                  ? `Восстановлено: ${result.updated}. Не найдено помещений по планам: ${result.missing}.`
                  : `Восстановлено помещений: ${result.updated}. Резервная копия создана в Neon.`,
              );
            } catch (error: any) {
              say(error.message || "Не удалось восстановить названия кабинетов");
            } finally {
              setRestoreRoomLabelsBusy(false);
            }
          }}
          onEditRoom={(r) => requestRoomEdit(r)}
          onTogglePlacement={async (r) => {
            const willAllow = Number(r.printer_placement_allowed) === 0;
            if (
              !(await askConfirmation({
                title: willAllow
                  ? "Открыть помещение для установки?"
                  : "Закрыть помещение для установки?",
                message: willAllow
                  ? `В помещении ${getPlanDisplayNumber(r.map_key, r.number)} можно будет размещать новые принтеры.`
                  : `В помещении ${getPlanDisplayNumber(r.map_key, r.number)} нельзя будет размещать новые принтеры. Уже установленные устройства останутся на месте.`,
                confirmLabel: willAllow
                  ? "Разрешить установку"
                  : "Запретить установку",
              }))
            )
              return;
            try {
              await api("/rooms/" + r.id + "/placement", "PATCH", {
                printerPlacementAllowed: willAllow,
              });
              await refresh();
              say("Доступность помещения обновлена");
            } catch (e: any) {
              say(e.message);
            }
          }}
          onAddPrinter={(r) => requestNewPrinter(r)}
          onCreateTicket={openTicketForm}
          roomTicketSummary={roomTicketSummary}
          onEditPrinter={(p) => {
            setEditing(p);
            setModal("printer");
          }}
          onDetachPrinter={detach}
          onDeletePrinter={(p) => remove("printers", p)}
        />
      )}
      {section === "printers" && (
        <main className="content-page printers-page-redesign">
          <div className="page-heading printers-page-heading">
            <div>
              <div className="eyebrow">УЧЁТ ОБОРУДОВАНИЯ</div>
              <h1>
                Принтеры{" "}
                <span className="count-pill">{printerCounts.total}</span>
              </h1>
              <p>Единый список оборудования, его состояния и расположения</p>
            </div>
            <button
              className="primary-btn"
              onClick={() => {
                setEditing(null);
                setModal("printer");
              }}
            >
              <Plus size={16} />
              Добавить принтер
            </button>
          </div>

          <section className="printer-stats" aria-label="Сводка по принтерам">
            <div className="printer-stat-card">
              <div className="printer-stat-icon">
                <Printer size={18} />
              </div>
              <div>
                <strong>{printerCounts.total}</strong>
                <span>Всего принтеров</span>
              </div>
            </div>
            <div className="printer-stat-card">
              <div className="printer-stat-icon is-working">
                <Check size={18} />
              </div>
              <div>
                <strong>{printerCounts.working}</strong>
                <span>Работают</span>
              </div>
            </div>
            <div className="printer-stat-card">
              <div className="printer-stat-icon is-attention">
                <AlertCircle size={18} />
              </div>
              <div>
                <strong>{printerCounts.attention}</strong>
                <span>Требуют внимания</span>
              </div>
            </div>
            <div className="printer-stat-card">
              <div className="printer-stat-icon is-broken">
                <X size={18} />
              </div>
              <div>
                <strong>{printerCounts.broken}</strong>
                <span>Не работают</span>
              </div>
            </div>
          </section>

          <section className="printers-list-section">
            <div className="printers-list-heading">
              <div>
                <h2>Список оборудования</h2>
                <p>
                  Показано <b>{filteredPrinters.length}</b> из{" "}
                  <b>{printerCounts.total}</b> устройств
                  {printerCounts.unassigned > 0 && (
                    <span className="unassigned-note">
                      {" "}
                      · Без помещения: {printerCounts.unassigned}
                    </span>
                  )}
                </p>
              </div>
              {filtersAreActive && (
                <button
                  className="printer-reset-filters"
                  onClick={resetPrinterFilters}
                >
                  Сбросить фильтры
                </button>
              )}
            </div>

            <div className="printers-filter-panel">
              <div className="printer-searchbox">
                <Search size={17} />
                <input
                  id="quick-search"
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  placeholder="Поиск по инвентарному номеру, модели, кабинету или серийному номеру"
                />
                {query && (
                  <button
                    type="button"
                    title="Очистить поиск"
                    onClick={() => setQuery("")}
                  >
                    <X size={15} />
                  </button>
                )}
              </div>
              <div className="printer-filter-controls">
                <select
                  aria-label="Фильтр по корпусу"
                  value={buildingFilter}
                  onChange={(e) => {
                    setBuildingFilter(e.target.value);
                    setFloorFilter("all");
                  }}
                >
                  <option value="all">Все корпуса</option>
                  {(data.buildings || []).map((b) => (
                    <option key={b.id} value={String(b.id)}>
                      {b.name || `Корпус ${b.id}`}
                    </option>
                  ))}
                  <option value="unassigned">Без помещения</option>
                </select>
                <select
                  aria-label="Фильтр по этажу"
                  value={floorFilter}
                  onChange={(e) => setFloorFilter(e.target.value)}
                  disabled={
                    buildingFilter === "unassigned" ||
                    availableFloors.length === 0
                  }
                >
                  <option value="all">Все этажи</option>
                  {availableFloors.map((f) => (
                    <option key={f} value={f}>
                      {f} этаж
                    </option>
                  ))}
                </select>
                <select
                  aria-label="Фильтр по состоянию"
                  value={statusFilter}
                  onChange={(e) => setStatusFilter(e.target.value)}
                >
                  <option value="all">Все состояния</option>
                  <option value="Работает">Работает</option>
                  <option value="Требует внимания">Требует внимания</option>
                  <option value="Не работает">Не работает</option>
                </select>
                <select
                  aria-label="Сортировка"
                  value={`${sortBy}:${sortDirection}`}
                  onChange={(e) => {
                    const [field, direction] = e.target.value.split(":");
                    setSortBy(field);
                    setSortDirection(direction);
                  }}
                >
                  <option value="inventory:asc">Сначала по инв. номеру</option>
                  <option value="inventory:desc">
                    По инв. номеру: наоборот
                  </option>
                  <option value="model:asc">По модели</option>
                  <option value="location:asc">По расположению</option>
                  <option value="status:asc">По состоянию</option>
                </select>
              </div>
            </div>

            {cartridgeFocusId !== null &&
              (() => {
                const focusCartridge = data.cartridges.find(
                  (c) => Number(c.id) === Number(cartridgeFocusId),
                );
                return (
                  <div className="cartridge-focus-banner">
                    <div>
                      <b>
                        Подбор по расходнику:{" "}
                        {focusCartridge?.name ||
                          focusCartridge?.model ||
                          "картридж"}
                      </b>
                      <span>
                        {focusCartridge?.article_number || "Артикул не указан"}{" "}
                        · показаны принтеры с установленным картриджем и модели,
                        для которых он указан совместимым
                      </span>
                    </div>
                    <button
                      type="button"
                      className="secondary-btn"
                      onClick={() => setCartridgeFocusId(null)}
                    >
                      <X size={14} />
                      Сбросить
                    </button>
                  </div>
                );
              })()}

            {selectedPrinter && (
              <section
                className="printer-compat-panel"
                aria-label="Поиск похожих принтеров"
              >
                <div className="printer-compat-heading">
                  <div>
                    <div className="eyebrow">
                      {hasSelectedCartridge
                        ? "ПОИСК ПО КАРТРИДЖУ"
                        : "ПОИСК ПО МОДЕЛИ ПРИНТЕРА"}
                    </div>
                    <h3>
                      {selectedPrinterDisplayName ||
                        "Принтер без указанной модели"}
                    </h3>
                    <p>
                      {selectedInstalledCartridgeLabel
                        ? `Установлен: ${selectedInstalledCartridgeLabel}. Сначала ищем устройства с тем же картриджем, затем — с подтверждённо совместимыми расходниками.`
                        : selectedPrinterModel
                          ? `Картридж не указан. Ищем другие устройства с точно такой же моделью: ${selectedPrinterDisplayName || selectedPrinterModel.model}.`
                          : "Картридж и модель принтера не указаны. Добавьте модель в карточку устройства, чтобы найти такие же принтеры."}
                    </p>
                  </div>
                  <button
                    type="button"
                    className="icon-btn"
                    title="Снять выделение"
                    onClick={() => setSelectedPrinterId(null)}
                  >
                    <X size={17} />
                  </button>
                </div>

                {compatibilitySearchLoading ? (
                  <div
                    className="compat-search-loading"
                    role="status"
                    aria-live="polite"
                  >
                    <div className="compat-search-loader" aria-hidden="true">
                      <Search size={20} strokeWidth={2.2} />
                    </div>
                    <div className="compat-search-copy">
                      <strong>Ищем похожие принтеры</strong>
                      <span>
                        {hasSelectedCartridge
                          ? "Сверяем картриджи и подтверждённую совместимость…"
                          : "Ищем устройства с такой же моделью…"}
                      </span>
                    </div>
                    <div className="compat-search-progress" aria-hidden="true">
                      <span />
                    </div>
                  </div>
                ) : hasSelectedCartridge ? (
                  <>
                    <div className="printer-compat-counts">
                      <div>
                        <strong>{sameCartridgePrinterIds.size}</strong>
                        <span>других принтеров с тем же картриджем</span>
                      </div>
                    </div>
                    {selectedCompatibleCartridges.length > 0 ? (
                      <div className="printer-compat-cartridges">
                        <span className="compat-list-label">
                          Картриджи, подтверждённые для этой модели
                        </span>
                        {selectedCompatibleCartridges.map(
                          ({ link, cartridge: item }) => (
                            <span
                              className={
                                "compat-cartridge-chip " +
                                (link.kind === "ALTERNATIVE"
                                  ? "is-alternative"
                                  : "is-exact")
                              }
                              key={item.id}
                            >
                              <b>{item.article_number || item.model}</b>
                              <small>
                                {item.name || item.model}
                                {link.kind === "ALTERNATIVE"
                                  ? " · альтернатива"
                                  : " · точная совместимость"}
                              </small>
                              {link.compatibility_source && (
                                <a
                                  href={link.compatibility_source}
                                  target="_blank"
                                  rel="noreferrer"
                                  title="Источник совместимости"
                                >
                                  Источник
                                </a>
                              )}
                            </span>
                          ),
                        )}
                      </div>
                    ) : (
                      <div className="printer-compat-empty">
                        Для этой модели пока нет подтверждённого списка
                        совместимых картриджей. Поиск других устройств по
                        установленному картриджу всё равно выполнен.
                      </div>
                    )}
                    <div className="printer-compat-legend">
                      <span>
                        <i className="is-same" /> Тот же картридж
                      </span>
                      <span>
                        <i className="is-compatible" /> Подтверждённо
                        совместимый картридж
                      </span>
                    </div>
                    {sameCartridgePrinterIds.size === 0 &&
                      compatibleCartridgePrinterIds.size === 0 && (
                        <div className="printer-compat-empty">
                          Других принтеров с таким же или совместимым картриджем
                          в базе пока нет.
                        </div>
                      )}
                  </>
                ) : selectedPrinterModel ? (
                  <>
                    <div className="printer-compat-counts">
                      <div>
                        <strong>{sameModelPrinterIds.size}</strong>
                        <span>других принтеров с такой же моделью</span>
                      </div>
                    </div>
                    <div className="printer-compat-legend">
                      <span>
                        <i className="is-same-model" /> Точное совпадение модели
                        из справочника
                      </span>
                    </div>
                    {sameModelPrinterIds.size === 0 && (
                      <div className="printer-compat-empty">
                        Других устройств этой модели в базе пока нет.
                      </div>
                    )}
                  </>
                ) : (
                  <div className="printer-compat-empty">
                    Чтобы выполнить поиск по модели, сначала выберите модель
                    принтера в карточке устройства.
                  </div>
                )}
              </section>
            )}

            <div className="equipment-table printers-table">
              <div className="table-head">
                <span>ПРИНТЕР</span>
                <span>РАСПОЛОЖЕНИЕ</span>
                <span>КАРТРИДЖ</span>
                <span>СОСТОЯНИЕ</span>
                <span>ДЕЙСТВИЯ</span>
              </div>
              {filteredPrinters.map((p) => {
                const location = getPrinterLocation(p);
                const status = p.status || "Не указано";
                const statusClass =
                  status === "Работает"
                    ? "is-working"
                    : status === "Не работает"
                      ? "is-broken"
                      : "is-attention";
                return (
                  <div
                    className={
                      "table-row printer-table-row" +
                      (Number(selectedPrinterId) === Number(p.id)
                        ? " is-selected"
                        : sameCartridgePrinterIds.has(Number(p.id))
                          ? " is-same-cartridge"
                          : compatibleCartridgePrinterIds.has(Number(p.id))
                            ? " is-compatible-cartridge"
                            : sameModelPrinterIds.has(Number(p.id))
                              ? " is-same-model"
                              : "")
                    }
                    key={p.id}
                    onClick={() =>
                      setSelectedPrinterId((current) =>
                        Number(current) === Number(p.id) ? null : Number(p.id),
                      )
                    }
                    onKeyDown={(e) => {
                      if (e.target !== e.currentTarget) return;
                      if (e.key === "Enter" || e.key === " ") {
                        e.preventDefault();
                        setSelectedPrinterId((current) =>
                          Number(current) === Number(p.id)
                            ? null
                            : Number(p.id),
                        );
                      }
                    }}
                    tabIndex={0}
                    role="button"
                    aria-pressed={Number(selectedPrinterId) === Number(p.id)}
                    title="Нажмите, чтобы найти похожие принтеры по картриджу или модели"
                  >
                    <div className="printer-inventory-cell">
                      <div className="printer-icon">
                        <Printer size={17} />
                      </div>
                      <div>
                        <b>
                          {p.brand || "Производитель не указан"}{" "}
                          {p.model_name || "Модель не указана"}
                        </b>
                        <small>
                          {p.responsible || "Ответственный не указан"}
                        </small>
                      </div>
                    </div>
                    <div className="printer-location-detail">
                      {location ? (
                        <>
                          <div>
                            <MapPin size={14} />
                            <b>{location.primary}</b>
                          </div>
                          <small>{location.secondary}</small>
                        </>
                      ) : (
                        <>
                          <div>
                            <MapPin size={14} />
                            <b>Не назначено</b>
                          </div>
                          <small>Помещение не выбрано</small>
                        </>
                      )}
                    </div>
                    <div className="printer-cartridge-cell">
                      <Package size={15} />
                      <span>
                        {p.cartridge_name || "Не установлен"}
                        {p.cartridge_article_number && (
                          <small>{p.cartridge_article_number}</small>
                        )}
                      </span>
                    </div>
                    <div>
                      <span className={`printer-status-chip ${statusClass}`}>
                        {status}
                      </span>
                    </div>
                    <div className="row-actions printer-row-actions">
                      <button
                        title={
                          p.room_id
                            ? "Показать на карте"
                            : "Назначить помещение"
                        }
                        onClick={(e) => {
                          e.stopPropagation();
                          if (p.room_id) jump(p);
                          else {
                            setEditing(p);
                            setModal("printer");
                          }
                        }}
                      >
                        {p.room_id ? (
                          <MapIcon size={16} />
                        ) : (
                          <MapPin size={16} />
                        )}
                      </button>
                      <button
                        title="Изменить"
                        onClick={(e) => {
                          e.stopPropagation();
                          setEditing(p);
                          setModal("printer");
                        }}
                      >
                        <Edit2 size={15} />
                      </button>
                      <button
                        title="Удалить"
                        onClick={(e) => {
                          e.stopPropagation();
                          remove("printers", p);
                        }}
                      >
                        <Trash2 size={15} />
                      </button>
                    </div>
                  </div>
                );
              })}
              {filteredPrinters.length === 0 && (
                <div className="empty-state printers-empty-state">
                  <Printer size={28} />
                  <h3>
                    {printerCounts.total === 0
                      ? "Список пока пуст"
                      : "Ничего не найдено"}
                  </h3>
                  <p>
                    {printerCounts.total === 0
                      ? "Добавьте первый принтер — после этого он появится здесь и на карте помещения."
                      : "Измените поисковый запрос или сбросьте фильтры."}
                  </p>
                  {printerCounts.total === 0 ? (
                    <button
                      className="primary-btn"
                      onClick={() => {
                        setEditing(null);
                        setModal("printer");
                      }}
                    >
                      <Plus size={15} />
                      Добавить принтер
                    </button>
                  ) : (
                    <button
                      className="secondary-btn"
                      onClick={resetPrinterFilters}
                    >
                      Сбросить фильтры
                    </button>
                  )}
                </div>
              )}
            </div>
          </section>

          <details className="printer-support-tools">
            <summary>
              <div>
                <b>Справочник моделей и настройки</b>
                <span>
                  {data.models.length} моделей · база совместимых расходников ·
                  импорт, экспорт и резервная копия
                </span>
              </div>
              <ChevronDown size={18} />
            </summary>
            <div className="printer-support-content">
              <CatalogTools
                models={data.models}
                cartridges={data.cartridges}
                onRefresh={refresh}
                notify={say}
                onEditModel={(m) => {
                  setEditing(m);
                  setModal("model");
                }}
                onFindCartridge={(id) => {
                  requestPrintersAccess();
                  setQuery("");
                  setSelectedPrinterId(null);
                  setCartridgeFocusId(Number(id));
                  say(
                    "Показываю устройства с этим картриджем и модели, для которых он подходит",
                  );
                }}
              />
              <div className="models-strip">
                <div>
                  <div className="eyebrow">СПРАВОЧНИК</div>
                  <b>Модели принтеров</b>
                  <span>{data.models.length} моделей</span>
                  <input
                    className="model-catalog-search"
                    value={modelQuery}
                    onChange={(e) => setModelQuery(e.target.value)}
                    placeholder="Поиск модели"
                  />
                </div>
                <button
                  className="secondary-btn"
                  onClick={() => {
                    setEditing(null);
                    setModal("model");
                  }}
                >
                  <Plus size={15} />
                  Добавить модель
                </button>
                {data.models.length > 0 && (
                  <div className="model-list">
                    {data.models
                      .filter((m) =>
                        [m.brand, m.model, m.aliases, m.notes]
                          .filter(Boolean)
                          .join(" ")
                          .toLocaleLowerCase("ru")
                          .includes(modelQuery.toLocaleLowerCase("ru")),
                      )
                      .map((m) => (
                        <div key={m.id}>
                          <span>
                            {m.brand} {m.model}
                            <small>
                              {m.notes || ""} ·{" "}
                              {
                                data.printers.filter((p) => p.model_id === m.id)
                                  .length
                              }{" "}
                              устройств ·{" "}
                              {data.compatibility
                                .filter((c) => c.printer_model_id === m.id)
                                .map((c) => {
                                  const linkedCartridge = data.cartridges.find(
                                    (x) => x.id === c.cartridge_id,
                                  );
                                  return (
                                    linkedCartridge?.name ||
                                    linkedCartridge?.model
                                  );
                                })
                                .filter(Boolean)
                                .join(", ") || "без совместимых картриджей"}
                            </small>
                          </span>
                          <button
                            title="Изменить"
                            onClick={() => {
                              setEditing(m);
                              setModal("model");
                            }}
                          >
                            <Edit2 size={13} />
                          </button>
                          <button
                            title="Удалить"
                            onClick={() => remove("models", m)}
                          >
                            <Trash2 size={13} />
                          </button>
                        </div>
                      ))}
                  </div>
                )}
              </div>
            </div>
          </details>
        </main>
      )}
      {ticketModalOpen && ticketRoom && (
        <div className="modal-backdrop ticket-modal-backdrop" onMouseDown={(event) => {
          if (event.target === event.currentTarget && !ticketSubmitBusy) {
            setTicketModalOpen(false);
            setTicketRoom(null);
          }
        }}>
          <form className="modal ticket-modal" onSubmit={submitSupportTicket}>
            <div className="modal-head">
              <div>
                <div className="eyebrow">ОБРАЩЕНИЕ В ТЕХНИЧЕСКУЮ СЛУЖБУ</div>
                <h2>Создать заявку</h2>
              </div>
              <button type="button" className="icon-btn" onClick={() => { setTicketModalOpen(false); setTicketRoom(null); }} aria-label="Закрыть" disabled={ticketSubmitBusy}>
                <X size={18}/>
              </button>
            </div>
            <div className="ticket-room-context">
              <MessageSquare size={17}/>
              <div><small>Кабинет</small><b>{ticketRoom.display_number || ticketRoom.number} · {ticketRoom.name}</b></div>
            </div>
            <label className="ticket-form-field">
              **ФИО**
              <input value={ticketForm.requesterName} onChange={(event) => setTicketForm((current) => ({ ...current, requesterName: event.target.value }))} autoComplete="name" maxLength={80} required placeholder="Иванов Иван Иванович"/>
            </label>
            <label className="ticket-form-field">
              **Номер телефона**
              <input type="tel" value={ticketForm.requesterPhone} onChange={(event) => setTicketForm((current) => ({ ...current, requesterPhone: event.target.value }))} autoComplete="tel" maxLength={40} required placeholder="+7 (___) ___-__-__"/>
            </label>
            <label className="ticket-form-field">
              **Суть вопроса или проблемы**
              <textarea value={ticketForm.issue} onChange={(event) => setTicketForm((current) => ({ ...current, issue: event.target.value }))} rows={5} maxLength={4000} required placeholder="Опишите, что произошло и какая помощь требуется..."/>
            </label>
            <div className="ticket-date-note"><CheckCircle2 size={14}/> Дата и время создания проставятся автоматически.</div>
            <p className="ticket-privacy-note">Контактные данные и текст заявки будут видны только администраторам.</p>
            {ticketSubmitError && <p className="form-error" role="alert">{ticketSubmitError}</p>}
            <div className="modal-actions">
              <button type="button" className="secondary-btn" onClick={() => { setTicketModalOpen(false); setTicketRoom(null); }} disabled={ticketSubmitBusy}>Отмена</button>
              <button type="submit" className="primary-btn" disabled={ticketSubmitBusy}>
                <MessageSquare size={15}/>{ticketSubmitBusy ? "Отправляем…" : "Отправить заявку"}
              </button>
            </div>
          </form>
        </div>
      )}
      {modal === "printer" && (
        <PrinterDialog
          data={data}
          editing={editing}
          defaultRoom={!editing ? room : null}
          onClose={() => {
            setModal(null);
            setEditing(null);
          }}
          onRefresh={refresh}
          onSaved={printerSaved}
        />
      )}
      {modal && modal !== "printer" && (
        <div
          className="modal-backdrop"
          onMouseDown={(e) => {
            if (e.target === e.currentTarget) {
              setModal(null);
              setEditing(null);
            }
          }}
        >
          <form className="modal" onSubmit={submit}>
            <div className="modal-head">
              <div>
                <div className="eyebrow">
                  {editing ? "ИЗМЕНЕНИЕ ДАННЫХ" : "НОВАЯ ЗАПИСЬ"}
                </div>
                <h2>
                  {modal === "printer"
                    ? "Принтер"
                    : modal === "model"
                      ? "Модель принтера"
                      : "Помещение"}
                </h2>
              </div>
              <button
                type="button"
                className="icon-btn"
                onClick={() => {
                  setModal(null);
                  setEditing(null);
                }}
              >
                <X size={18} />
              </button>
            </div>
            {modal === "printer" && (
              <>
                <label>
                  Инвентарный номер
                  <input
                    name="inventory"
                    required
                    defaultValue={editing?.inventory}
                    placeholder="Например, 004821"
                  />
                </label>
                <div className="form-grid">
                  <label>
                    Модель принтера
                    <select
                      name="modelId"
                      defaultValue={editing?.model_id || ""}
                    >
                      <option value="">Выберите модель</option>
                      {data.models.map((m) => (
                        <option key={m.id} value={m.id}>
                          {m.brand} {m.model}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label>
                    Помещение
                    <select
                      id="roomField"
                      name="roomId"
                      defaultValue={editing?.room_id || room?.id || ""}
                    >
                      <option value="">Не указано</option>
                      {data.rooms.map((r) => (
                        <option key={r.id} value={r.id}>
                          Корпус {r.building_id} · этаж {r.floor_number} ·{" "}
                          {getPlanDisplayNumber(r.map_key, r.number)}
                        </option>
                      ))}
                    </select>
                  </label>
                </div>
                <div className="form-grid">
                  <label>
                    Картридж
                    <select
                      name="cartridgeId"
                      defaultValue={editing?.cartridge_id || ""}
                    >
                      <option value="">Не указан</option>
                      {data.cartridges.map((c) => (
                        <option key={c.id} value={c.id}>
                          {c.brand} {c.model}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label>
                    Состояние
                    <select
                      name="status"
                      defaultValue={editing?.status || "Работает"}
                    >
                      <option>Работает</option>
                      <option>Требует внимания</option>
                      <option>Не работает</option>
                    </select>
                  </label>
                </div>
                <label>
                  Примечание
                  <input
                    name="note"
                    defaultValue={editing?.note}
                    placeholder="Необязательно"
                  />
                </label>
                {data.models.length === 0 && (
                  <p className="form-hint">
                    Сначала добавьте модель принтера в справочник ниже списка.
                  </p>
                )}
              </>
            )}
            {modal === "model" && (
              <>
                <div className="form-grid">
                  <label>
                    Производитель{" "}
                    <span className="optional-label">необязательно</span>
                    <input
                      name="brand"
                      defaultValue={editing?.brand}
                      placeholder="Например, HP"
                    />
                  </label>
                  <label>
                    Модель
                    <input
                      name="model"
                      required
                      defaultValue={editing?.model}
                      placeholder="Полное название"
                    />
                  </label>
                </div>
                <div className="form-grid">
                  <label>
                    Альтернативные обозначения
                    <input
                      name="aliases"
                      defaultValue={
                        Array.isArray(editing?.aliases)
                          ? editing.aliases.join(", ")
                          : editing?.aliases || ""
                      }
                      placeholder="Через запятую"
                    />
                  </label>
                  <label>
                    Тип устройства
                    <select
                      name="deviceType"
                      defaultValue={editing?.device_type || ""}
                    >
                      <option value="">Не указан</option>
                      <option>Принтер</option>
                      <option>МФУ</option>
                    </select>
                  </label>
                </div>
                <div className="form-grid">
                  <label>
                    Технология печати
                    <input
                      name="technology"
                      defaultValue={editing?.technology || ""}
                      placeholder="Лазерная, струйная…"
                    />
                  </label>
                  <label>
                    Цветность
                    <input
                      name="colorMode"
                      defaultValue={editing?.color_mode || ""}
                      placeholder="Цветная / монохромная"
                    />
                  </label>
                </div>
                <div className="form-grid">
                  <label>
                    Формат печати
                    <input
                      name="printFormat"
                      defaultValue={editing?.print_format || ""}
                      placeholder="A4, A3…"
                    />
                  </label>
                  <label>
                    Источник URL
                    <input
                      name="sourceUrl"
                      type="url"
                      defaultValue={editing?.source_url || ""}
                      placeholder="Необязательно"
                    />
                  </label>
                </div>
                <label>
                  Дата проверки
                  <input
                    name="verifiedAt"
                    type="date"
                    defaultValue={editing?.verified_at?.slice(0, 10) || ""}
                  />
                </label>
                <label>
                  Комментарий
                  <input
                    name="notes"
                    defaultValue={editing?.notes || ""}
                    placeholder="Необязательно"
                  />
                </label>
              </>
            )}
            {modal === "room" && (
              <>
                <label>
                  Отображаемый номер помещения
                  <input
                    name="displayNumber"
                    defaultValue={String(
                      editing?.display_number ?? editing?.number ?? "",
                    )}
                    placeholder="Например, 125"
                    required
                  />
                </label>
                <label>
                  Название помещения
                  <input
                    name="name"
                    defaultValue={editing?.name}
                    placeholder="Например, Бухгалтерия"
                  />
                </label>
              </>
            )}
            <div className="modal-actions">
              <button
                type="button"
                className="secondary-btn"
                onClick={() => {
                  setModal(null);
                  setEditing(null);
                }}
              >
                Отмена
              </button>
              <button className="primary-btn">
                <Check size={15} />
                Сохранить
              </button>
            </div>
          </form>
        </div>
      )}
      {confirmation && (
        <div
          className="modal-backdrop confirm-backdrop"
          onMouseDown={(e) => {
            if (e.target === e.currentTarget) settleConfirmation(false);
          }}
        >
          <section
            className="modal confirm-modal"
            role="alertdialog"
            aria-modal="true"
            aria-labelledby="confirm-dialog-title"
            aria-describedby="confirm-dialog-message"
          >
            <div className="confirm-dialog-mark">
              {confirmation.destructive ? (
                <AlertCircle size={21} />
              ) : (
                <Check size={21} />
              )}
            </div>
            <div className="confirm-dialog-copy">
              <h2 id="confirm-dialog-title">{confirmation.title}</h2>
              <p id="confirm-dialog-message">{confirmation.message}</p>
            </div>
            <div className="modal-actions">
              <button
                type="button"
                className="secondary-btn"
                onClick={() => settleConfirmation(false)}
              >
                Отмена
              </button>
              <button
                type="button"
                className={
                  confirmation.destructive ? "danger-btn" : "primary-btn"
                }
                onClick={() => settleConfirmation(true)}
              >
                {confirmation.confirmLabel || "Подтвердить"}
              </button>
            </div>
          </section>
        </div>
      )}
      {roomEditPasswordOpen && (
        <div
          className="modal-backdrop map-password-backdrop"
          onMouseDown={(e) => {
            if (e.target === e.currentTarget && !passwordBusy) {
              setRoomEditPasswordOpen(false);
              setRoomEditPassword("");
              setRoomEditPasswordError("");
              setPendingRoomEdit(null);
            }
          }}
        >
          <form
            className="modal map-password-modal"
            onSubmit={async (e) => {
              e.preventDefault();
              setRoomEditPasswordError("");
              setPasswordBusy(true);
              try {
                await api("/map/verify-password", "POST", { password: roomEditPassword });
                setPrintersAccessGranted(true);
                setEditMode(true);
                setRoomEditPasswordOpen(false);
                setRoomEditPassword("");
                setEditing(pendingRoomEdit);
                setModal("room");
                setPendingRoomEdit(null);
              } catch (error: any) {
                setRoomEditPasswordError(
                  error.message || "Не удалось подтвердить пароль",
                );
                setRoomEditPassword("");
              } finally {
                setPasswordBusy(false);
              }
            }}
          >
            <div className="modal-head">
              <div>
                <div className="eyebrow">ИЗМЕНЕНИЕ ПОМЕЩЕНИЯ</div>
                <h2>Подтверждение доступа</h2>
              </div>
              <button
                type="button"
                className="icon-btn"
                disabled={passwordBusy}
                onClick={() => {
                  setRoomEditPasswordOpen(false);
                  setRoomEditPassword("");
                  setRoomEditPasswordError("");
                  setPendingRoomEdit(null);
                }}
                aria-label="Закрыть"
              >
                <X size={18} />
              </button>
            </div>
            <p className="password-explainer">
              Введите пароль администратора, чтобы изменить номер или название помещения.
              После проверки откроется форма редактирования.
            </p>
            <PasswordField
              label="Пароль администратора"
              value={roomEditPassword}
              onChange={setRoomEditPassword}
            />
            {roomEditPasswordError && (
              <p className="form-error" role="alert">
                {roomEditPasswordError}
              </p>
            )}
            <div className="modal-actions">
              <button
                type="button"
                className="secondary-btn"
                disabled={passwordBusy}
                onClick={() => {
                  setRoomEditPasswordOpen(false);
                  setRoomEditPassword("");
                  setRoomEditPasswordError("");
                  setPendingRoomEdit(null);
                }}
              >
                Отмена
              </button>
              <button
                className="primary-btn"
                type="submit"
                disabled={passwordBusy}
              >
                <Check size={15} />
                {passwordBusy ? "Проверяем…" : "Подтвердить"}
              </button>
            </div>
          </form>
        </div>
      )}
      {printerPasswordOpen && (
        <div
          className="modal-backdrop map-password-backdrop"
          onMouseDown={(e) => {
            if (e.target === e.currentTarget && !passwordBusy) {
              setPrinterPasswordOpen(false);
              setPrinterPassword("");
              setPrinterPasswordError("");
              setPendingPrinterRoom(null);
            }
          }}
        >
          <form
            className="modal map-password-modal"
            onSubmit={async (e) => {
              e.preventDefault();
              setPrinterPasswordError("");
              setPasswordBusy(true);
              try {
                await api("/printers/verify-add-password", "POST", { password: printerPassword });
                setPrintersAccessGranted(true);
                setEditMode(true);
                setPrinterPasswordOpen(false);
                setPrinterPassword("");
                setRoom(pendingPrinterRoom);
                setEditing(null);
                setModal("printer");
                setPendingPrinterRoom(null);
              } catch (error: any) {
                setPrinterPasswordError(
                  error.message || "Не удалось подтвердить пароль",
                );
                setPrinterPassword("");
              } finally {
                setPasswordBusy(false);
              }
            }}
          >
            <div className="modal-head">
              <div>
                <div className="eyebrow">ДОБАВЛЕНИЕ ОБОРУДОВАНИЯ</div>
                <h2>Подтверждение доступа</h2>
              </div>
              <button
                type="button"
                className="icon-btn"
                disabled={passwordBusy}
                onClick={() => {
                  setPrinterPasswordOpen(false);
                  setPrinterPassword("");
                  setPrinterPasswordError("");
                  setPendingPrinterRoom(null);
                }}
                aria-label="Закрыть"
              >
                <X size={18} />
              </button>
            </div>
            <p className="password-explainer">
              Подтвердите доступ администратора, чтобы добавить оборудование. Откроется
              карточка принтера, а выбранное помещение сохранится автоматически.
            </p>
            <PasswordField
              label="Пароль администратора"
              value={printerPassword}
              onChange={setPrinterPassword}
            />
            {printerPasswordError && (
              <p className="form-error" role="alert">
                {printerPasswordError}
              </p>
            )}
            <div className="modal-actions">
              <button
                type="button"
                className="secondary-btn"
                disabled={passwordBusy}
                onClick={() => {
                  setPrinterPasswordOpen(false);
                  setPrinterPassword("");
                  setPrinterPasswordError("");
                  setPendingPrinterRoom(null);
                }}
              >
                Отмена
              </button>
              <button
                className="primary-btn"
                type="submit"
                disabled={passwordBusy}
              >
                <Check size={15} />
                {passwordBusy ? "Проверяем…" : "Подтвердить"}
              </button>
            </div>
          </form>
        </div>
      )}
      {printersTabPasswordOpen && (
        <div
          className="modal-backdrop map-password-backdrop"
          onMouseDown={(e) => {
            if (e.target === e.currentTarget && !passwordBusy) {
              setPrintersTabPasswordOpen(false);
              setPrintersTabPassword("");
              setPrintersTabPasswordError("");
            }
          }}
        >
          <form
            className="modal map-password-modal"
            onSubmit={async (e) => {
              e.preventDefault();
              setPrintersTabPasswordError("");
              setPasswordBusy(true);
              try {
                await api("/printers/verify-management-password", "POST", { password: printersTabPassword });
                setPrintersAccessGranted(true);
                setEditMode(true);
                setPrintersTabPasswordOpen(false);
                setPrintersTabPassword("");
                setSection("printers");
                setRoom(null);
                setPrinter(null);
                setSelectedPrinterId(null);
                setCartridgeFocusId(null);
              } catch (error: any) {
                setPrintersTabPasswordError(
                  error.message || "Не удалось подтвердить пароль",
                );
                setPrintersTabPassword("");
              } finally {
                setPasswordBusy(false);
              }
            }}
          >
            <div className="modal-head">
              <div>
                <div className="eyebrow">ЗАЩИЩЁННЫЙ РАЗДЕЛ</div>
                <h2>Доступ к принтерам</h2>
              </div>
              <button
                type="button"
                className="icon-btn"
                disabled={passwordBusy}
                onClick={() => {
                  setPrintersTabPasswordOpen(false);
                  setPrintersTabPassword("");
                  setPrintersTabPasswordError("");
                }}
                aria-label="Закрыть"
              >
                <X size={18} />
              </button>
            </div>
            <p className="password-explainer">
              После подтверждения пароля откроются список принтеров и инструменты
              управления оборудованием. Доступ сохранится до закрытия браузера.
            </p>
            <PasswordField
              label="Пароль администратора"
              value={printersTabPassword}
              onChange={setPrintersTabPassword}
              placeholder="Введите пароль"
            />
            {printersTabPasswordError && (
              <p className="form-error" role="alert">
                {printersTabPasswordError}
              </p>
            )}
            <div className="modal-actions">
              <button
                type="button"
                className="secondary-btn"
                onClick={() => {
                  setPrintersTabPasswordOpen(false);
                  setPrintersTabPassword("");
                  setPrintersTabPasswordError("");
                }}
              >
                Отмена
              </button>
              <button
                className="primary-btn"
                type="submit"
                disabled={passwordBusy}
              >
                <Check size={15} />
                {passwordBusy ? "Проверяем…" : "Подтвердить"}
              </button>
            </div>
          </form>
        </div>
      )}
      {mapPasswordOpen && (
        <div
          className="modal-backdrop map-password-backdrop"
          onMouseDown={(e) => {
            if (e.target === e.currentTarget && !passwordBusy) {
              setMapPasswordOpen(false);
              setMapPassword("");
              setMapPasswordError("");
            }
          }}
        >
          <form
            className="modal map-password-modal"
            onSubmit={async (e) => {
              e.preventDefault();
              setMapPasswordError("");
              setPasswordBusy(true);
              try {
                await api("/map/verify-password", "POST", { password: mapPassword });
                setPrintersAccessGranted(true);
                setEditMode(true);
                setMapPasswordOpen(false);
                setMapPassword("");
                say("Управление картой включено");
              } catch (error: any) {
                setMapPasswordError(
                  error.message || "Не удалось подтвердить пароль",
                );
                setMapPassword("");
              } finally {
                setPasswordBusy(false);
              }
            }}
          >
            <div className="modal-head">
              <div>
                <div className="eyebrow">ДОСТУП К РЕДАКТИРОВАНИЮ</div>
                <h2>Управление картой</h2>
              </div>
              <button
                type="button"
                className="icon-btn"
                disabled={passwordBusy}
                onClick={() => {
                  setMapPasswordOpen(false);
                  setMapPassword("");
                  setMapPasswordError("");
                }}
                aria-label="Закрыть"
              >
                <X size={18} />
              </button>
            </div>
            <p className="password-explainer">
              Пароль включит режим управления картой: вы сможете редактировать
              помещения и их доступность для размещения принтеров.
            </p>
            <PasswordField
              label="Пароль администратора"
              value={mapPassword}
              onChange={setMapPassword}
            />
            {mapPasswordError && (
              <p className="form-error" role="alert">
                {mapPasswordError}
              </p>
            )}
            <div className="modal-actions">
              <button
                type="button"
                className="secondary-btn"
                onClick={() => {
                  setMapPasswordOpen(false);
                  setMapPassword("");
                  setMapPasswordError("");
                }}
              >
                Отмена
              </button>
              <button
                className="primary-btn"
                type="submit"
                disabled={passwordBusy}
              >
                <Check size={15} />
                {passwordBusy ? "Проверяем…" : "Подтвердить"}
              </button>
            </div>
          </form>
        </div>
      )}
      {toast && (
        <div className="toast">
          <Check size={16} />
          {toast}
        </div>
      )}
      <div className="keyboard-hint">
        <Command size={12} />
        НГПК · локальный режим
      </div>
    </div>
  );
}

createRoot(document.getElementById("root")!).render(<App />);
