import React, { useMemo, useState } from "react";
import { Check, ChevronDown, MapPin, Plus, Printer, X } from "lucide-react";
import { floorPlanRegistry, getBuildingSection } from "./plans/registry";
import type { BuildingId, SectionId } from "./plans/types";
type Item = { id: number; [key: string]: any };
type Data = {
  buildings: Item[];
  floors: Item[];
  rooms: Item[];
  models: Item[];
  cartridges: Item[];
  compatibility: Item[];
  printers?: Item[];
};
type Props = {
  data: Data;
  editing: Item | null;
  defaultRoom: Item | null;
  onClose: () => void;
  onRefresh: () => Promise<void>;
  onSaved: (result: { id: number; roomId: number | null }) => Promise<void>;
};
const api = async (path: string, method = "GET", body?: any) => {
  const r = await fetch("/api" + path, {
    method,
    headers: { "Content-Type": "application/json" },
    body: body ? JSON.stringify(body) : undefined,
  });
  const d = await r.json();
  if (!r.ok) throw Error(d.error || "Не удалось выполнить операцию");
  return d;
};
export function PrinterDialog({
  data,
  editing,
  defaultRoom,
  onClose,
  onRefresh,
  onSaved,
}: Props) {
  const initialModel = data.models.find(
    (m) => Number(m.id) === Number(editing?.model_id),
  );
  const initialRoom = data.rooms.find(
    (r) => Number(r.id) === Number(editing?.room_id ?? defaultRoom?.id),
  );
  const [modelId, setModelId] = useState(String(editing?.model_id || ""));
  const [modelBrand, setModelBrand] = useState(
    String(initialModel?.brand || ""),
  );
  const [roomBuilding, setRoomBuilding] = useState(
    String(initialRoom?.building_id || ""),
  );
  const [roomSection, setRoomSection] = useState(
    String(initialRoom?.section_id || ""),
  );
  const [roomFloor, setRoomFloor] = useState(
    String(
      Number(initialRoom?.floor_number) > 0 ? initialRoom?.floor_number : "",
    ),
  );
  const [roomId, setRoomId] = useState(
    String(editing?.room_id ?? defaultRoom?.id ?? ""),
  );
  const [newModel, setNewModel] = useState(false),
    [newBrand, setNewBrand] = useState(""),
    [newModelName, setNewModelName] = useState(""),
    [newTechnology, setNewTechnology] = useState("Лазерный");
  const [saving, setSaving] = useState(false),
    [modelSaving, setModelSaving] = useState(false),
    [error, setError] = useState("");
  const selectedModel = data.models.find((m) => String(m.id) === modelId);
  const sectionLabel = (buildingId: number, storedSectionId: string) => {
    const sectionId =
      storedSectionId === "upm"
        ? "upm"
        : storedSectionId === "workshops"
          ? "workshops"
          : "main";
    return (
      getBuildingSection(buildingId as BuildingId, sectionId as SectionId)
        ?.name || "Основная часть"
    );
  };
  const displayRoomNumber = (value: unknown) =>
    String(value ?? "").replace(/^(?:УПМ|Мастерские)-/i, "");
  const getPlanRoomNumber = (planRoom: any, fallback: unknown) => {
    const display = planRoom?.displayNumber;
    return display != null && String(display).trim()
      ? String(display).trim()
      : planRoom?.number != null
        ? String(planRoom.number)
        : displayRoomNumber(fallback);
  };
  const roomOptions = useMemo(
    () =>
      data.rooms
        .filter(
          (r) =>
            Number(r.printer_placement_allowed) !== 0 &&
            Number(r.floor_number) > 0,
        )
        .map((r) => {
          const planEntry = floorPlanRegistry.find((entry) =>
            entry.plan?.rooms.some((room) => room.key === r.map_key),
          );
          const planRoom = planEntry?.plan?.rooms.find(
            (room) => room.key === r.map_key,
          );
          const sectionName = planEntry
            ? getBuildingSection(planEntry.buildingId, planEntry.sectionId)
                ?.name || sectionLabel(r.building_id, r.section_id || "main")
            : sectionLabel(r.building_id, r.section_id || "main");
          return {
            room: r,
            buildingId: String(r.building_id),
            sectionId: String(
              r.section_id || (Number(r.building_id) === 2 ? "main-2" : "main"),
            ),
            floorNumber: String(r.floor_number),
            sectionName,
            label:
              `Корпус ${r.building_id} · ${sectionName} · ${r.floor_number} этаж · помещение ` +
              `${getPlanRoomNumber(planRoom, r.number)}` +
              (r.name || planRoom?.name
                ? ` — ${r.name || planRoom?.name}`
                : ""),
          };
        }),
    [data.rooms],
  );
  const currentForbiddenRoom = editing?.room_id
    ? data.rooms.find(
        (r) =>
          r.id === editing.room_id && Number(r.printer_placement_allowed) === 0,
      )
    : undefined;
  const currentForbiddenPlanRoom = currentForbiddenRoom
    ? floorPlanRegistry
        .flatMap((entry) => entry.plan?.rooms || [])
        .find((planRoom) => planRoom.key === currentForbiddenRoom.map_key)
    : undefined;
  const currentForbiddenLabel = currentForbiddenRoom
    ? `Корпус ${currentForbiddenRoom.building_id} · ${sectionLabel(currentForbiddenRoom.building_id, currentForbiddenRoom.section_id || "main")} · ${currentForbiddenRoom.floor_number} этаж · помещение ${getPlanRoomNumber(currentForbiddenPlanRoom, currentForbiddenRoom.number)}${currentForbiddenRoom.name ? " — " + currentForbiddenRoom.name : ""}`
    : "";
  const mapLocation = defaultRoom
    ? roomOptions.find((o) => o.room.id === defaultRoom.id)?.label
    : null;
  const standardBrands = [
    "Brother",
    "Canon",
    "HP",
    "Kyocera",
    "Pantum",
    "Epson",
    "Lexmark",
    "Samsung",
  ];
  const modelBrands = Array.from(
    new Set([
      ...standardBrands,
      ...data.models.map((m) => String(m.brand || "").trim()).filter(Boolean),
    ]),
  ).sort((a, b) => a.localeCompare(b, "ru", { sensitivity: "base" }));
  // После выбора производителя показываем только его модели в выпадающем списке.
  // Отдельное текстовое поле поиска не требуется: список уже сужен брендом.
  const visibleModels = data.models
    .filter((m) => modelBrand && String(m.brand || "") === modelBrand)
    .sort((a, b) =>
      String(a.model || "").localeCompare(String(b.model || ""), "ru", {
        sensitivity: "base",
      }),
    );
  const roomBuildings = Array.from(
    new Set(roomOptions.map((o) => o.buildingId)),
  ).sort();
  const roomSections = Array.from(
    new Map(
      roomOptions
        .filter((o) => !roomBuilding || o.buildingId === roomBuilding)
        .map((o) => [o.sectionId, o.sectionName]),
    ).entries(),
  );
  const roomFloors = Array.from(
    new Set(
      roomOptions
        .filter(
          (o) =>
            (!roomBuilding || o.buildingId === roomBuilding) &&
            (!roomSection || o.sectionId === roomSection),
        )
        .map((o) => o.floorNumber),
    ),
  ).sort((a, b) => Number(a) - Number(b));
  const selectableRooms = roomOptions.filter(
    (o) =>
      (!roomBuilding || o.buildingId === roomBuilding) &&
      (!roomSection || o.sectionId === roomSection) &&
      (!roomFloor || o.floorNumber === roomFloor),
  );
  const compatibleCartridges = data.compatibility
    .filter((link: Item) => Number(link.printer_model_id) === Number(modelId))
    .map((link: Item) => ({
      link,
      cartridge: data.cartridges.find(
        (item) => Number(item.id) === Number(link.cartridge_id),
      ),
    }))
    .filter((item): item is { link: Item; cartridge: Item } =>
      Boolean(item.cartridge),
    );
  const createModel = async () => {
    setError("");
    if (!newBrand.trim()) {
      setError("Укажите производителя принтера.");
      return;
    }
    if (!newModelName.trim()) {
      setError("Укажите модель принтера.");
      return;
    }
    setModelSaving(true);
    try {
      const created = await api("/models", "POST", {
        brand: newBrand.trim(),
        model: newModelName.trim(),
        technology: newTechnology,
      });
      await onRefresh();
      setModelId(String(created.id));
      setModelBrand(newBrand.trim());
      setNewModel(false);
      setNewBrand("");
      setNewModelName("");
    } catch (e: any) {
      setError(e.message);
    } finally {
      setModelSaving(false);
    }
  };
  const save = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    setError("");
    const f = new FormData(e.currentTarget);
    // Внутреннее уникальное поле БД заполняем названием модели; пользователю
    // инвентарный AUTO-код не показываем.
    const modelLabel = selectedModel
      ? `${selectedModel.brand} ${selectedModel.model}`.trim()
      : "Принтер";
    const existingInventory = (data.printers || [])
      .filter((p) => Number(p.id) !== Number(editing?.id))
      .map((p) => String(p.inventory || ""));
    let inventory = modelLabel;
    let suffix = 2;
    while (existingInventory.includes(inventory)) {
      inventory = `${modelLabel} (${suffix})`;
      suffix += 1;
    }
    if (!modelId) {
      setError("Выберите модель принтера или создайте новую.");
      return;
    }
    const finalRoomId =
      defaultRoom && !editing ? defaultRoom.id : roomId ? Number(roomId) : null;
    if (!finalRoomId) {
      setError("Выберите помещение для установки принтера.");
      return;
    }
    if (
      finalRoomId &&
      Number(
        data.rooms.find((r) => r.id === finalRoomId)?.printer_placement_allowed,
      ) === 0 &&
      finalRoomId !== editing?.room_id
    ) {
      setError("Это помещение нельзя назначить местом установки принтера.");
      return;
    }
    const payload = {
      inventory,
      serialNumber: editing?.serial_number || "",
      modelId: Number(modelId),
      roomId: finalRoomId,
      status: editing?.status || "Работает",
      cartridgeId: (() => {
        const existingStillCompatible =
          Number(editing?.model_id) === Number(modelId) &&
          compatibleCartridges.some(
            ({ cartridge }) =>
              Number(cartridge.id) === Number(editing?.cartridge_id),
          );
        if (existingStillCompatible) return Number(editing?.cartridge_id);
        const preferred =
          compatibleCartridges.find(
            ({ link }) =>
              String(link.kind || "").toUpperCase() !== "ALTERNATIVE",
          ) || compatibleCartridges[0];
        return preferred ? Number(preferred.cartridge.id) : null;
      })(),
      responsible: String(f.get("responsible") || "").trim(),
      lastRefillDate: editing?.last_refill_date || "",
      lastCartridgeChangeDate: editing?.last_cartridge_change_date || "",
      note: editing?.note || "",
      roomLabel: roomOptions.find((o) => o.room.id === finalRoomId)?.label,
    };
    setSaving(true);
    try {
      const result = await api(
        "/printers" + (editing ? "/" + editing.id : ""),
        editing ? "PUT" : "POST",
        payload,
      );
      await onSaved({ id: result.id || editing?.id, roomId: finalRoomId });
    } catch (e: any) {
      setError(e.message);
    } finally {
      setSaving(false);
    }
  };
  return (
    <div
      className="modal-backdrop"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget && !saving && !modelSaving) onClose();
      }}
    >
      <form className="modal printer-dialog" onSubmit={save}>
        <style>{`
          .printer-dialog { display:flex; flex-direction:column; gap:0; box-sizing:border-box; }
          .printer-dialog .printer-form-section { min-width:0; }
          .printer-dialog .modal-actions { position:sticky; bottom:0; z-index:4; display:flex; justify-content:flex-end; align-items:center; gap:10px; flex-wrap:nowrap; width:100%; box-sizing:border-box; margin:18px 0 0; padding:14px 0 10px; border-top:1px solid #e3e8ed; background:#f8fafb; }
          .printer-dialog .modal-actions button { min-height:42px; flex:0 0 auto; margin:0; white-space:nowrap; }
          .printer-dialog .room-step-picker .form-grid { display:grid; grid-template-columns:repeat(2,minmax(0,1fr)); gap:14px; align-items:start; }
          .printer-dialog .room-step-picker label, .printer-dialog .model-step-label { min-width:0; display:flex; flex-direction:column; gap:7px; }
          .printer-dialog .room-step-picker select, .printer-dialog .model-step-label select { width:100%; min-width:0; height:44px; box-sizing:border-box; }
          .printer-dialog .model-options { width:100%; box-sizing:border-box; }
          .printer-dialog .model-options-list { max-height:220px; overflow:auto; }
          .printer-dialog .model-options-list button { min-height:48px; }
          .printer-dialog .model-filter input:disabled { opacity:.55; cursor:not-allowed; }
          .printer-dialog .model-picker { margin-bottom:0; }
          .printer-dialog .field-label-required { display:block; margin:0 0 9px; color:#43554a; font-size:11px; font-weight:650; }
          .printer-dialog .field-required-star, .printer-dialog .field-label-required > span { color:#b77935; font-size:13px; font-weight:800; margin-left:3px; }
          .printer-dialog .model-step-grid { display:grid; grid-template-columns:repeat(2,minmax(0,1fr)); gap:14px; align-items:start; }
          .printer-dialog .model-step-grid .simple-label { min-width:0; margin:0; }
          .printer-dialog .model-step-grid select, .printer-dialog .model-step-grid input { width:100%; min-width:0; height:44px; box-sizing:border-box; }
          .printer-dialog .model-step-model { display:flex; flex-direction:column; gap:7px; }
          .printer-dialog .model-step-hint { color:#7a8793; font-size:10px; font-weight:400; }
          .printer-dialog .model-step-create { margin-top:10px; }
          .printer-dialog select:disabled, .printer-dialog input:disabled { opacity:.58; cursor:not-allowed; }
          @media(max-width:620px) { .printer-dialog .model-step-grid { grid-template-columns:1fr; } }
          .printer-dialog .printer-form-section { padding-bottom:18px; margin-bottom:18px; border-bottom:1px solid #e6ebef; }
          .printer-dialog .printer-form-section:last-of-type { border-bottom:0; margin-bottom:0; }
          @media(max-width:620px) { .printer-dialog .room-step-picker .form-grid { grid-template-columns:1fr; } .printer-dialog .modal-actions { position:sticky; bottom:0; } }
        `}</style>
        <div className="modal-head">
          <div>
            <div className="eyebrow">
              {editing ? "УПРАВЛЕНИЕ ОБОРУДОВАНИЕМ" : "НОВОЕ УСТРОЙСТВО"}
            </div>
            <h2>{editing ? "Данные принтера" : "Добавить принтер"}</h2>
          </div>
          <button
            type="button"
            className="icon-btn"
            aria-label="Закрыть форму"
            onClick={onClose}
          >
            <X size={18} />
          </button>
        </div>
        <section className="printer-form-section printer-form-simple">
          <div className="printer-form-section-head">
            <Printer size={15} />
            <b>Основная информация</b>
          </div>
          <div className="model-picker model-picker-steps">
            <label className="field-label-required">
              Модель принтера <span aria-hidden="true">*</span>
            </label>
            <div className="model-step-grid">
              <label className="simple-label">
                1. Производитель
                <select
                  value={modelBrand}
                  onChange={(e) => {
                    const value = e.target.value;
                    setModelBrand(value);
                    setModelId("");
                    if (value === "__other__") {
                      setNewBrand("");
                      setNewModel(true);
                    } else {
                      setNewBrand(
                        value &&
                          !data.models.some(
                            (m) => String(m.brand || "") === value,
                          )
                          ? value
                          : "",
                      );
                    }
                    setError("");
                  }}
                >
                  <option value="">Выберите производителя</option>
                  {modelBrands.map((brand) => (
                    <option key={brand} value={brand}>
                      {brand}
                    </option>
                  ))}
                  <option value="__other__">Другой производитель</option>
                </select>
              </label>
              <label className="simple-label model-step-model">
                2. Модель
                <select
                  value={modelId}
                  onChange={(e) => setModelId(e.target.value)}
                  disabled={!modelBrand || modelBrand === "__other__"}
                  required
                >
                  <option value="">
                    {modelBrand === "__other__"
                      ? "Укажите производителя и создайте модель ниже"
                      : modelBrand
                        ? "Выберите модель"
                        : "Сначала выберите производителя"}
                  </option>
                  {visibleModels.map((m) => (
                    <option key={m.id} value={String(m.id)}>
                      {m.model}
                    </option>
                  ))}
                </select>
                {modelBrand && !visibleModels.length && (
                  <small className="model-step-hint">
                    {modelBrand === "__other__"
                      ? "Укажите название производителя и модель в форме ниже."
                      : "Для этого производителя пока нет моделей в справочнике. Можно создать новую."}
                  </small>
                )}
              </label>
            </div>
            <button
              type="button"
              className="new-model-trigger model-step-create"
              onClick={() => {
                setNewModel((v) => !v);
                if (!newModel)
                  setNewBrand(modelBrand !== "__other__" ? modelBrand : "");
                setError("");
              }}
            >
              <Plus size={14} />
              {newModel ? "Скрыть форму" : "Создать новую модель"}
            </button>
          </div>
          {newModel && (
            <div className="inline-model-form">
              <div className="inline-model-title">
                Новая модель{" "}
                <span>после сохранения она будет выбрана автоматически</span>
              </div>
              <div className="form-grid">
                <label>
                  Производитель{" "}
                  {modelBrand === "__other__" ? (
                    <span className="field-required-star">*</span>
                  ) : (
                    <span className="optional-label">необязательно</span>
                  )}
                  <input
                    value={newBrand}
                    onChange={(e) => setNewBrand(e.target.value)}
                    placeholder="Например, Ricoh"
                    required={modelBrand === "__other__"}
                  />
                </label>
                <label>
                  Модель <span className="field-required-star">*</span>
                  <input
                    value={newModelName}
                    onChange={(e) => setNewModelName(e.target.value)}
                    placeholder="Например, i-SENSYS LBP6030"
                  />
                </label>
              </div>
              <label className="simple-label">
                Тип устройства
                <select
                  value={newTechnology}
                  onChange={(e) => setNewTechnology(e.target.value)}
                >
                  <option>Лазерный</option>
                  <option>Струйный</option>
                  <option>Сублимационный</option>
                  <option>Термопечать ZINK</option>
                  <option>МФУ</option>
                </select>
              </label>
              <button
                type="button"
                className="inline-model-save"
                disabled={modelSaving}
                onClick={createModel}
              >
                {modelSaving ? "Создаём…" : "Создать и выбрать модель"}
              </button>
            </div>
          )}
        </section>
        <section className="printer-form-section">
          <div className="printer-form-section-head">
            <MapPin size={15} />
            <b>Расположение</b>
          </div>
          {defaultRoom && !editing ? (
            <div className="fixed-location">
              <span>{mapLocation || "Помещение " + defaultRoom.number}</span>
              <small>Выбрано на карте</small>
            </div>
          ) : (
            <div className="room-step-picker">
              <div className="form-grid">
                <label className="simple-label">
                  1. Корпус
                  <select
                    value={roomBuilding}
                    onChange={(e) => {
                      setRoomBuilding(e.target.value);
                      setRoomSection("");
                      setRoomFloor("");
                      setRoomId("");
                    }}
                  >
                    <option value="">Выберите корпус</option>
                    {roomBuildings.map((id) => (
                      <option key={id} value={id}>
                        Корпус {id}
                      </option>
                    ))}
                  </select>
                </label>
                <label className="simple-label">
                  2. Часть корпуса
                  <select
                    value={roomSection}
                    onChange={(e) => {
                      setRoomSection(e.target.value);
                      setRoomFloor("");
                      setRoomId("");
                    }}
                    disabled={!roomBuilding}
                  >
                    <option value="">Выберите часть</option>
                    {roomSections.map(([id, name]) => (
                      <option key={String(id)} value={String(id)}>
                        {String(name)}
                      </option>
                    ))}
                  </select>
                </label>
                <label className="simple-label">
                  3. Этаж
                  <select
                    value={roomFloor}
                    onChange={(e) => {
                      setRoomFloor(e.target.value);
                      setRoomId("");
                    }}
                    disabled={!roomBuilding || !roomSection}
                  >
                    <option value="">Выберите этаж</option>
                    {roomFloors.map((value) => (
                      <option key={value} value={value}>
                        {value} этаж
                      </option>
                    ))}
                  </select>
                </label>
                <label className="simple-label">
                  <span className="room-field-caption">
                    4. Помещение{" "}
                    <span className="field-required-star" aria-hidden="true">
                      *
                    </span>
                  </span>
                  <select
                    value={roomId}
                    onChange={(e) => setRoomId(e.target.value)}
                    required
                    disabled={!roomBuilding || !roomSection || !roomFloor}
                  >
                    <option value="">Выберите помещение</option>
                    {selectableRooms.map(({ room, label }) => (
                      <option key={room.id} value={room.id}>
                        {label.replace(/^Корпус \d+ · .*? · \d+ этаж · /, "")}
                      </option>
                    ))}
                  </select>
                </label>
              </div>
              {currentForbiddenRoom && (
                <div className="form-hint">
                  Текущая привязка к этому помещению сохранена. Для новой
                  установки выберите доступное помещение.
                </div>
              )}
            </div>
          )}
        </section>
        <section className="printer-form-section">
          <div className="printer-form-section-head">
            <b>Ответственный</b>
            <span>необязательно</span>
          </div>
          <label className="simple-label">
            ФИО ответственного
            <input
              name="responsible"
              defaultValue={editing?.responsible || ""}
              placeholder="ФИО сотрудника"
            />
          </label>
        </section>
        {error && (
          <div className="form-error" role="alert">
            {error}
          </div>
        )}
        <div className="modal-actions">
          <button
            type="button"
            className="secondary-btn"
            onClick={onClose}
            disabled={saving || modelSaving}
          >
            Отмена
          </button>
          <button className="primary-btn" disabled={saving || modelSaving}>
            {saving ? (
              "Сохраняем…"
            ) : (
              <>
                <Check size={15} />
                Сохранить принтер
              </>
            )}
          </button>
        </div>
      </form>
    </div>
  );
}
