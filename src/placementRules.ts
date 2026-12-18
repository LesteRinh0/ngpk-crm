export function normalizeRoomCategory(value: unknown): string {
  return String(value || "")
    .toLocaleLowerCase("ru")
    .replace(/ё/g, "е")
    .replace(/[\s\-‐‑‒–—_.,№#]+/g, "");
}

/** Exact category matching with only known descriptive variants. */
export function isPrinterPlacementForbidden(
  name: unknown,
  type?: unknown,
): boolean {
  const values = [
    normalizeRoomCategory(name),
    normalizeRoomCategory(type),
  ].filter(Boolean);
  return values.some(
    (value) =>
      /^(?:туалет|туалетмужской|туалетженский)$/.test(value) ||
      /^(?:вестибюль|вестибюльныйхолл)$/.test(value) ||
      /^(?:буфет|буфетраздаточная)$/.test(value) ||
      /^(?:холл|главныйхолл)$/.test(value) ||
      /^(?:гардероб|гардеробный)$/.test(value) ||
      /^переход$/.test(value) ||
      /^(?:подсобноепомещение|подсобноепомещение\d+)$/.test(value) ||
      /^музей$/.test(value),
  );
}
