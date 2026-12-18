import React, { useEffect, useState } from "react";
import {
  Database,
  Download,
  ExternalLink,
  FileUp,
  History,
  Search,
  ShieldCheck,
  Upload,
  X,
} from "lucide-react";
import { parseCatalogFile, CatalogRow } from "./catalogFiles";
type Item = { id: number; [k: string]: any };
type Props = {
  models: Item[];
  cartridges: Item[];
  onRefresh: () => Promise<any>;
  notify: (s: string) => void;
  onEditModel: (m: Item) => void;
  onFindCartridge: (id: number) => void;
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
const importTypes = [
  ["manufacturers", "Производители"],
  ["models", "Модели принтеров"],
  ["cartridges", "Картриджи"],
  ["compatibility", "Связи совместимости"],
];
const templateColumns: Record<string, string[]> = {
  manufacturers: ["name"],
  models: [
    "manufacturer",
    "model",
    "aliases",
    "deviceType",
    "technology",
    "colorMode",
    "printFormat",
    "sourceUrl",
    "verifiedAt",
  ],
  cartridges: [
    "manufacturer",
    "name",
    "articleNumber",
    "type",
    "color",
    "yieldPages",
    "sourceUrl",
    "compatibilitySource",
  ],
  compatibility: [
    "cartridgeArticle",
    "printerManufacturer",
    "printerModel",
    "type",
    "compatibilitySource",
  ],
};
export function CatalogTools({
  models,
  cartridges,
  onRefresh,
  notify,
  onEditModel,
  onFindCartridge,
}: Props) {
  const [localQuery, setLocalQuery] = useState(""),
    [localResults, setLocalResults] = useState<any>(null),
    [externalQuery, setExternalQuery] = useState(""),
    [manufacturer, setManufacturer] = useState(""),
    [external, setExternal] = useState<any>(null),
    [externalBusy, setExternalBusy] = useState(false),
    [draft, setDraft] = useState<any>(null),
    [duplicate, setDuplicate] = useState<Item | null>(null),
    [confirmed, setConfirmed] = useState<number[]>([]);
  const [importType, setImportType] = useState("models"),
    [fileRows, setFileRows] = useState<CatalogRow[] | null>(null),
    [importPreview, setImportPreview] = useState<any>(null),
    [history, setHistory] = useState<Item[] | null>(null),
    [busy, setBusy] = useState(false);
  useEffect(() => {
    if (!localQuery.trim()) {
      setLocalResults(null);
      return;
    }
    const timer = setTimeout(
      () =>
        api("/catalog/search-local?q=" + encodeURIComponent(localQuery))
          .then(setLocalResults)
          .catch(() => setLocalResults(null)),
      180,
    );
    return () => clearTimeout(timer);
  }, [localQuery]);
  const findExternal = async (e?: React.FormEvent) => {
    e?.preventDefault();
    setExternalBusy(true);
    setDraft(null);
    setDuplicate(null);
    try {
      setExternal(
        await api(
          "/catalog/external-search?q=" +
            encodeURIComponent(externalQuery) +
            "&manufacturer=" +
            encodeURIComponent(manufacturer),
        ),
      );
    } catch (err: any) {
      notify(err.message);
    } finally {
      setExternalBusy(false);
    }
  };
  const openPreview = async (value: any) => {
    try {
      const p = await api("/catalog/external-preview", "POST", value);
      setDraft(p.preview);
      setDuplicate(p.duplicate);
      setConfirmed([]);
    } catch (e: any) {
      notify(e.message);
    }
  };
  const saveExternal = async () => {
    if (!draft) return;
    setBusy(true);
    try {
      const d = {
        ...draft,
        confirmedCartridges: (draft.cartridges || []).filter(
          (_: any, i: number) => confirmed.includes(i),
        ),
      };
      await api("/catalog/external-save", "POST", d);
      await onRefresh();
      setDraft(null);
      notify("Проверенная модель добавлена в локальный каталог");
    } catch (e: any) {
      notify(e.message);
    } finally {
      setBusy(false);
    }
  };
  const openManual = (url: string) =>
    openPreview({
      manufacturer,
      model: externalQuery,
      sourceUrl: url,
      verifiedAt: new Date().toISOString(),
      cartridges: [],
    });
  const readFile = async (file?: File) => {
    if (!file) return;
    setBusy(true);
    try {
      const rows = await parseCatalogFile(file);
      setFileRows(rows);
      setImportPreview(
        await api("/catalog/import-preview", "POST", {
          type: importType,
          rows,
        }),
      );
    } catch (e: any) {
      setFileRows(null);
      setImportPreview(null);
      notify(e.message);
    } finally {
      setBusy(false);
    }
  };
  const previewImport = async (rows = fileRows) => {
    if (!rows) return;
    setBusy(true);
    try {
      setImportPreview(
        await api("/catalog/import-preview", "POST", {
          type: importType,
          rows,
        }),
      );
    } catch (e: any) {
      notify(e.message);
    } finally {
      setBusy(false);
    }
  };
  const commitImport = async () => {
    if (!fileRows) return;
    setBusy(true);
    try {
      const out = await api("/catalog/import-commit", "POST", {
        type: importType,
        rows: fileRows,
      });
      await onRefresh();
      notify("Импортировано строк: " + out.imported);
      setImportPreview(null);
      setFileRows(null);
    } catch (e: any) {
      notify(e.message);
    } finally {
      setBusy(false);
    }
  };
  const exportCatalog = async () => {
    try {
      const data = await api("/catalog/export"),
        url = URL.createObjectURL(
          new Blob([JSON.stringify(data, null, 2)], {
            type: "application/json",
          }),
        ),
        a = document.createElement("a");
      a.href = url;
      a.download = "printoffice-catalog.json";
      a.click();
      URL.revokeObjectURL(url);
    } catch (e: any) {
      notify(e.message);
    }
  };
  const getHistory = async () => {
    try {
      setHistory(await api("/catalog/history"));
    } catch (e: any) {
      notify(e.message);
    }
  };
  const downloadTemplate = () => {
    const content = "\uFEFF" + templateColumns[importType].join(";") + "\r\n",
      url = URL.createObjectURL(
        new Blob([content], { type: "text/csv;charset=utf-8" }),
      ),
      a = document.createElement("a");
    a.href = url;
    a.download = "printoffice-" + importType + "-template.csv";
    a.click();
    URL.revokeObjectURL(url);
  };
  return (
    <section className="catalog-tools">
      <div className="catalog-tools-heading">
        <div>
          <div className="eyebrow">
            ЛОКАЛЬНЫЙ КАТАЛОГ · РАБОТАЕТ БЕЗ ИНТЕРНЕТА
          </div>
          <h2>Каталог моделей и данных</h2>
          <p>
            Сначала поиск по локальной базе. Внешние сведения попадают в каталог
            только после проверки.
          </p>
        </div>
        <div className="catalog-tools-actions">
          <button className="secondary-btn" onClick={exportCatalog}>
            <Download size={14} />
            Экспорт
          </button>
          <a
            className="secondary-btn"
            href="/api/catalog/backup"
            download="printoffice-backup.sqlite"
          >
            <Database size={14} />
            Резервная копия
          </a>
        </div>
      </div>
      <label className="catalog-local-search">
        <Search size={16} />
        <input
          value={localQuery}
          onChange={(e) => setLocalQuery(e.target.value)}
          placeholder="Локально: производитель, модель, артикул картриджа, вариант написания"
        />
      </label>
      {localResults && (
        <div className="catalog-local-results">
          <b>Локальные результаты</b>
          {localResults.models.map((m: Item) => (
            <div key={"m" + m.id}>
              <span>
                <b>
                  {m.brand} {m.model}
                </b>
                <small>
                  {m.aliases || "Без альтернативных обозначений"} ·{" "}
                  {m.technology || "Технология не указана"}
                </small>
              </span>
              <button className="secondary-btn" onClick={() => onEditModel(m)}>
                Открыть модель
              </button>
            </div>
          ))}
          {localResults.cartridges.map((c: Item) => (
            <div key={"c" + c.id}>
              <span>
                <b>
                  {c.manufacturer || c.brand} {c.name || c.model}
                </b>
                <small>
                  {c.article_number || "Артикул не указан"} · картридж
                </small>
              </span>
              <button
                className="secondary-btn"
                onClick={() => onFindCartridge(c.id)}
              >
                Совместимые принтеры
              </button>
            </div>
          ))}
          {!localResults.models.length && !localResults.cartridges.length && (
            <p>В локальном каталоге совпадений нет.</p>
          )}
        </div>
      )}
      <details className="catalog-tool-accordion">
        <summary>
          <FileUp size={15} />
          Импорт CSV / XLSX
        </summary>
        <div className="catalog-import-tools">
          <label>
            Тип данных
            <select
              value={importType}
              onChange={(e) => {
                const next = e.target.value;
                setImportType(next);
                setImportPreview(null);
                if (fileRows)
                  api("/catalog/import-preview", "POST", {
                    type: next,
                    rows: fileRows,
                  })
                    .then(setImportPreview)
                    .catch((x: any) => notify(x.message));
              }}
            >
              {importTypes.map(([id, label]) => (
                <option key={id} value={id}>
                  {label}
                </option>
              ))}
            </select>
          </label>
          <button
            type="button"
            className="secondary-btn"
            onClick={downloadTemplate}
          >
            Скачать шаблон CSV
          </button>
          <label className="file-picker">
            <Upload size={15} />
            Выбрать CSV или XLSX
            <input
              type="file"
              accept=".csv,.xlsx,text/csv"
              onChange={(e) => readFile(e.target.files?.[0])}
            />
          </label>
          <small>
            Колонки шаблона соответствуют выбранному типу; первый лист
            используется для XLSX.
          </small>
          {busy && <span>Обработка…</span>}
          {importPreview && (
            <div className="import-preview">
              <b>
                Предварительный просмотр: {importPreview.valid.length} новых
                строк из {importPreview.total}
              </b>
              {importPreview.warnings.map((x: any, i: number) => (
                <p className="import-warning" key={"w" + i}>
                  Строка {x.row}: {x.message}
                </p>
              ))}
              {importPreview.errors.map((x: any, i: number) => (
                <p className="import-error" key={"e" + i}>
                  Строка {x.row}: {x.message}
                </p>
              ))}
              <div className="import-sample">
                {fileRows?.slice(0, 5).map((r, i) => (
                  <pre key={i}>{JSON.stringify(r)}</pre>
                ))}
              </div>
              <button
                className="primary-btn"
                disabled={
                  busy ||
                  !importPreview.valid.length ||
                  !!importPreview.errors.length
                }
                onClick={commitImport}
              >
                Проверить и импортировать
              </button>
              <button
                className="secondary-btn"
                onClick={() => {
                  setImportPreview(null);
                  setFileRows(null);
                }}
              >
                Отмена
              </button>
            </div>
          )}
        </div>
      </details>
      <details className="catalog-tool-accordion">
        <summary>
          <ExternalLink size={15} />
          Найти модель в интернете
        </summary>
        <form className="external-search-form" onSubmit={findExternal}>
          <label>
            Производитель
            <input
              list="catalog-manufacturer-list"
              value={manufacturer}
              onChange={(e) => setManufacturer(e.target.value)}
              placeholder="Например, HP"
            />
            <datalist id="catalog-manufacturer-list">
              {[
                "HP",
                "Canon",
                "Brother",
                "Epson",
                "Kyocera",
                "Xerox",
                "Ricoh",
                "Lexmark",
                "Pantum",
                "Konica Minolta",
                "OKI",
                "Samsung",
              ].map((v) => (
                <option key={v} />
              ))}
            </datalist>
          </label>
          <label>
            Модель
            <input
              value={externalQuery}
              onChange={(e) => setExternalQuery(e.target.value)}
              placeholder="Точное название модели"
            />
          </label>
          <button
            className="primary-btn"
            disabled={externalBusy || !externalQuery.trim()}
          >
            <Search size={14} />
            {externalBusy ? "Ищем…" : "Найти в интернете"}
          </button>
        </form>
        {external && (
          <div className="external-results">
            <p>
              {external.notice ||
                "Получено результатов: " +
                  external.verifiedResults.length +
                  ". Ничего не записано в локальную базу."}
            </p>
            {external.errors?.map((x: string, i: number) => (
              <small key={i}>{x}</small>
            ))}
            {external.searchHits?.map((hit: any, i: number) => (
              <div className="external-result" key={"hit" + i}>
                <span>
                  <b>{hit.title}</b>
                  <small>
                    {hit.snippet ||
                      "Сведения не извлечены автоматически; проверьте страницу источника."}
                  </small>
                </span>
                <button
                  className="secondary-btn"
                  onClick={() =>
                    openPreview({
                      manufacturer,
                      model: externalQuery,
                      sourceUrl: hit.url,
                      verifiedAt: external.retrievedAt,
                      cartridges: [],
                    })
                  }
                >
                  Проверить и заполнить
                </button>
                <a href={hit.url} target="_blank" rel="noreferrer">
                  <ExternalLink size={14} />
                </a>
              </div>
            ))}
            {external.verifiedResults.map((r: any, i: number) => (
              <div className="external-result" key={i}>
                <span>
                  <b>
                    {r.manufacturer} {r.model}
                  </b>
                  <small>
                    {r.sourceName} · получено{" "}
                    {new Date(
                      r.verifiedAt || external.retrievedAt,
                    ).toLocaleString()}
                  </small>
                </span>
                <button
                  className="secondary-btn"
                  onClick={() =>
                    openPreview({
                      ...r,
                      verifiedAt: r.verifiedAt || external.retrievedAt,
                    })
                  }
                >
                  <ShieldCheck size={14} />
                  Проверить сведения
                </button>
                <a
                  href={r.sourceUrl}
                  target="_blank"
                  rel="noreferrer"
                  aria-label="Открыть источник"
                >
                  <ExternalLink size={14} />
                </a>
              </div>
            ))}
            {!external.verifiedResults.length &&
              !external.searchHits?.length && (
                <div className="official-links">
                  <b>Официальные страницы для ручной проверки</b>
                  {external.officialSearchLinks.map((s: any, i: number) => (
                    <div key={i}>
                      <a href={s.url} target="_blank" rel="noreferrer">
                        {s.name} · открыть поиск <ExternalLink size={12} />
                      </a>
                      <button
                        className="secondary-btn"
                        onClick={() => openManual(s.url)}
                      >
                        Заполнить предварительный просмотр
                      </button>
                    </div>
                  ))}
                </div>
              )}
          </div>
        )}
      </details>
      <details className="catalog-tool-accordion">
        <summary>
          <History size={15} />
          История обновлений каталога
        </summary>
        <div className="catalog-history">
          <button className="secondary-btn" onClick={getHistory}>
            Обновить историю
          </button>
          {history?.map((h) => (
            <div key={h.id}>
              <b>
                {h.event_type === "created"
                  ? "Добавлено"
                  : h.event_type === "updated"
                    ? "Изменено"
                    : "Удалено"}{" "}
                · {h.entity_type}
              </b>
              <span>{h.details}</span>
              <small>
                {h.created_at}
                {h.source_url && (
                  <>
                    {" "}
                    ·{" "}
                    <a href={h.source_url} target="_blank" rel="noreferrer">
                      источник
                    </a>
                  </>
                )}
              </small>
            </div>
          ))}
        </div>
      </details>
      {draft && (
        <div className="external-preview-backdrop">
          <form
            className="external-preview"
            onSubmit={(e) => {
              e.preventDefault();
              saveExternal();
            }}
          >
            <div className="modal-head">
              <div>
                <div className="eyebrow">ПРОВЕРКА ПЕРЕД ДОБАВЛЕНИЕМ</div>
                <h2>Предварительный просмотр модели</h2>
              </div>
              <button
                type="button"
                className="icon-btn"
                onClick={() => setDraft(null)}
              >
                <X size={17} />
              </button>
            </div>
            {duplicate && (
              <p className="import-warning">
                Похожая модель уже есть: {duplicate.brand} {duplicate.model}.
                Изменения в локальную запись не внесутся.
              </p>
            )}
            <div className="form-grid">
              <label>
                Производитель
                <input
                  value={draft.manufacturer || ""}
                  onChange={(e) =>
                    setDraft({ ...draft, manufacturer: e.target.value })
                  }
                />
              </label>
              <label>
                Модель
                <input
                  required
                  value={draft.model || ""}
                  onChange={(e) =>
                    setDraft({ ...draft, model: e.target.value })
                  }
                />
              </label>
            </div>
            <div className="form-grid">
              <label>
                Альтернативные обозначения
                <input
                  value={
                    Array.isArray(draft.aliases)
                      ? draft.aliases.join(", ")
                      : draft.aliases || ""
                  }
                  onChange={(e) =>
                    setDraft({
                      ...draft,
                      aliases: e.target.value
                        .split(",")
                        .map((x: string) => x.trim())
                        .filter(Boolean),
                    })
                  }
                />
              </label>
              <label>
                Тип устройства
                <input
                  value={draft.deviceType || ""}
                  onChange={(e) =>
                    setDraft({ ...draft, deviceType: e.target.value })
                  }
                  placeholder="Принтер / МФУ"
                />
              </label>
            </div>
            <div className="form-grid">
              <label>
                Технология
                <input
                  value={draft.technology || ""}
                  onChange={(e) =>
                    setDraft({ ...draft, technology: e.target.value })
                  }
                />
              </label>
              <label>
                Цветность
                <input
                  value={draft.colorMode || ""}
                  onChange={(e) =>
                    setDraft({ ...draft, colorMode: e.target.value })
                  }
                />
              </label>
            </div>
            <div className="form-grid">
              <label>
                Формат печати
                <input
                  value={draft.printFormat || ""}
                  onChange={(e) =>
                    setDraft({ ...draft, printFormat: e.target.value })
                  }
                />
              </label>
              <label>
                Источник URL
                <input
                  required
                  value={draft.sourceUrl || ""}
                  onChange={(e) =>
                    setDraft({ ...draft, sourceUrl: e.target.value })
                  }
                />
              </label>
            </div>
            <label>
              Дата проверки
              <input
                type="datetime-local"
                value={String(draft.verifiedAt || "").slice(0, 16)}
                onChange={(e) =>
                  setDraft({
                    ...draft,
                    verifiedAt: new Date(e.target.value).toISOString(),
                  })
                }
              />
            </label>
            {draft.cartridges?.length > 0 && (
              <div className="external-cartridge-checks">
                <b>Поддерживаемые картриджи — подтвердите каждый отдельно</b>
                {draft.cartridges.map((c: any, i: number) => (
                  <label key={i}>
                    <input
                      type="checkbox"
                      checked={confirmed.includes(i)}
                      onChange={(e) =>
                        setConfirmed(
                          e.target.checked
                            ? [...confirmed, i]
                            : confirmed.filter((x) => x !== i),
                        )
                      }
                    />
                    {c.name}
                    {c.articleNumber && " · " + c.articleNumber}
                    <small>{c.sourceUrl || draft.sourceUrl}</small>
                  </label>
                ))}
              </div>
            )}
            <div className="modal-actions">
              <button
                type="button"
                className="secondary-btn"
                onClick={() => setDraft(null)}
              >
                Отмена
              </button>
              <button className="primary-btn" disabled={busy || !!duplicate}>
                <ShieldCheck size={15} />
                Добавить подтверждённое
              </button>
            </div>
          </form>
        </div>
      )}
    </section>
  );
}
