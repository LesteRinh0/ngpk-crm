export type ExternalModel = {
  manufacturer: string;
  model: string;
  aliases?: string[];
  deviceType?: string;
  technology?: string;
  colorMode?: string;
  printFormat?: string;
  cartridges?: Array<{
    name: string;
    articleNumber?: string;
    manufacturer?: string;
    sourceUrl?: string;
  }>;
  sourceUrl: string;
  sourceName?: string;
  verifiedAt?: string;
};

const officialSupport: Record<
  string,
  { label: string; url: (q: string) => string }
> = {
  hp: {
    label: "HP Support",
    url: (q) =>
      `https://support.hp.com/us-en/search?q=${encodeURIComponent(q)}`,
  },
  canon: {
    label: "Canon Support",
    url: (q) =>
      `https://www.usa.canon.com/support?search=${encodeURIComponent(q)}`,
  },
  brother: {
    label: "Brother Support",
    url: (q) =>
      `https://support.brother.com/g/b/productsearch.aspx?lang=en&search=${encodeURIComponent(q)}`,
  },
  epson: {
    label: "Epson Support",
    url: (q) =>
      `https://epson.com/Support/Printers/sh/s1?search=${encodeURIComponent(q)}`,
  },
  kyocera: {
    label: "Kyocera Support",
    url: (q) => `https://www.kyoceradocumentsolutions.com/en/support/`,
  },
  xerox: {
    label: "Xerox Support",
    url: (q) =>
      `https://www.support.xerox.com/en-us/search?query=${encodeURIComponent(q)}`,
  },
  ricoh: {
    label: "Ricoh Support",
    url: (q) => `https://www.ricoh-usa.com/en/support-and-download`,
  },
  lexmark: {
    label: "Lexmark Support",
    url: (q) =>
      `https://support.lexmark.com/en_us/search.html?query=${encodeURIComponent(q)}`,
  },
  pantum: {
    label: "Pantum Support",
    url: (q) => `https://global.pantum.com/support/`,
  },
  "konica minolta": {
    label: "Konica Minolta Support",
    url: (q) => `https://www.konicaminolta.eu/eu-en/support`,
  },
  oki: {
    label: "OKI Support",
    url: (q) => `https://www.oki.com/eu/printing/support/`,
  },
  samsung: {
    label: "Samsung Support",
    url: (q) =>
      `https://www.samsung.com/us/support/search/?query=${encodeURIComponent(q)}`,
  },
};
const searchDomains: Record<string, string> = {
  hp: "support.hp.com",
  canon: "canon-europe.com",
  brother: "support.brother.com",
  epson: "epson.com",
  kyocera: "kyoceradocumentsolutions.com",
  xerox: "support.xerox.com",
  ricoh: "ricoh.com",
  lexmark: "support.lexmark.com",
  pantum: "pantum.com",
  "konica minolta": "konicaminolta.com",
  oki: "oki.com",
  samsung: "samsung.com",
};
const decodeXml = (s: string) =>
  s
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1")
    .replace(/<[^>]*>/g, "")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .trim();

function cleanModel(value: any): ExternalModel | null {
  const manufacturer = String(value?.manufacturer || "").trim();
  const model = String(value?.model || "").trim();
  const sourceUrl = String(value?.sourceUrl || value?.source_url || "").trim();
  if (!manufacturer || !model || !/^https?:\/\//i.test(sourceUrl)) return null;
  const cartridges = Array.isArray(value.cartridges)
    ? value.cartridges.slice(0, 30).flatMap((c: any) => {
        const name = String(c?.name || "").trim();
        return name
          ? [
              {
                name,
                articleNumber: String(
                  c.articleNumber || c.article_number || "",
                ),
                manufacturer: String(c.manufacturer || ""),
                sourceUrl: /^https?:\/\//i.test(String(c.sourceUrl || ""))
                  ? String(c.sourceUrl)
                  : undefined,
              },
            ]
          : [];
      })
    : [];
  return {
    manufacturer,
    model,
    aliases: Array.isArray(value.aliases)
      ? value.aliases
          .map(String)
          .map((x: string) => x.trim())
          .filter(Boolean)
          .slice(0, 30)
      : [],
    deviceType: String(value.deviceType || value.device_type || ""),
    technology: String(value.technology || ""),
    colorMode: String(value.colorMode || value.color_mode || ""),
    printFormat: String(value.printFormat || value.print_format || ""),
    cartridges,
    sourceUrl,
    sourceName: String(
      value.sourceName || value.source_name || "Внешний источник",
    ),
    verifiedAt: String(
      value.verifiedAt || value.verified_at || new Date().toISOString(),
    ),
  };
}

/** Optional adapters return JSON {results:[normalized printer models]}; local search remains independent. */
export async function searchExternalCatalog(query: string, manufacturer = "") {
  const normalized = `${manufacturer} ${query}`.trim();
  const configured = String(process.env.PRINTOFFICE_CATALOG_SOURCES || "")
    .split(";")
    .map((x) => x.trim())
    .filter(Boolean);
  const sources = Object.entries(officialSupport)
    .filter(
      ([key]) =>
        !manufacturer || manufacturer.toLocaleLowerCase("en").includes(key),
    )
    .map(([, source]) => ({ name: source.label, url: source.url(normalized) }));
  const results: ExternalModel[] = [];
  const errors: string[] = [];
  const searchHits: Array<{
    title: string;
    snippet: string;
    url: string;
    sourceName: string;
  }> = [];
  try {
    const vendorKey = Object.keys(searchDomains).find((k) =>
      manufacturer.toLocaleLowerCase("en").includes(k),
    );
    const domain = vendorKey ? searchDomains[vendorKey] : "";
    const searchText = domain
      ? "site:" + domain + " " + normalized
      : normalized;
    const bingUrl = new URL("https://www.bing.com/search");
    bingUrl.searchParams.set("format", "rss");
    bingUrl.searchParams.set("q", searchText);
    const response = await fetch(bingUrl, {
      signal: AbortSignal.timeout(7000),
      headers: { Accept: "application/rss+xml, application/xml, text/xml" },
    });
    if (!response.ok) throw new Error("HTTP " + response.status);
    const xml = await response.text();
    for (const item of xml.match(/<item\b[\s\S]*?<\/item>/gi) || []) {
      const get = (tag: string) =>
        decodeXml(
          item.match(
            new RegExp(
              "<" + tag + "(?:\\s[^>]*)?>([\\s\\S]*?)</" + tag + ">",
              "i",
            ),
          )?.[1] || "",
        );
      const title = get("title"),
        url = get("link"),
        snippet = get("description");
      if (title && /^https?:\/\//i.test(url))
        searchHits.push({ title, snippet, url, sourceName: domain || "Bing" });
      if (searchHits.length >= 10) break;
    }
  } catch (error: any) {
    errors.push("Веб-поиск: " + String(error?.message || "недоступен"));
  }
  await Promise.all(
    configured.map(async (endpoint) => {
      try {
        const url = new URL(endpoint);
        url.searchParams.set("q", normalized);
        const response = await fetch(url, {
          signal: AbortSignal.timeout(9000),
          headers: { Accept: "application/json" },
        });
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        const payload: any = await response.json();
        const rows = Array.isArray(payload)
          ? payload
          : Array.isArray(payload?.results)
            ? payload.results
            : [];
        results.push(
          ...(rows.map(cleanModel).filter(Boolean) as ExternalModel[]),
        );
      } catch (error: any) {
        errors.push(
          `${new URL(endpoint).host}: ${String(error?.message || "ошибка источника")}`,
        );
      }
    }),
  );
  return {
    query: normalized,
    retrievedAt: new Date().toISOString(),
    providerConfigured: configured.length > 0,
    verifiedResults: results.slice(0, 30),
    officialSearchLinks: sources,
    searchHits,
    notice: results.length
      ? ""
      : searchHits.length
        ? "Получены ссылки для проверки. Характеристики и совместимость нужно подтвердить по источнику; локальный каталог не изменён."
        : configured.length
          ? "Источники не вернули подтверждённые записи. Проверьте официальные страницы по ссылкам."
          : "Автоматический источник не настроен. Откройте официальную страницу и внесите найденные сведения в предварительный просмотр вручную.",
    errors,
  };
}
