import cache from "@/lib/cache";

/**
 * Dependency-free RSS 2.0 / Atom parsing for the market news rail.
 *
 * Safety contract: input is capped at 1 MB, DTD/entity declarations are
 * stripped before parsing (no external entity expansion), and the parser
 * never throws — unreadable input yields an empty list.
 */

export interface RssItem {
  id: string;
  title: string;
  summary: string;
  source: string;
  url: string;
  publishedAt: string;
}

export interface RssSource {
  id: string;
  name: string;
  url: string;
}

export const RSS_MAX_BYTES = 1024 * 1024;
const RSS_MAX_ITEMS = 50;
const RSS_CACHE_TTL_SECONDS = 15 * 60;
const RSS_FETCH_TIMEOUT_MS = 8000;

// Feed URLs are the publishers' public RSS endpoints (no key), verified once
// on 2026-12-13 from a local machine: Livemint, Economic Times, Business Today
// and Google News answered 200 XML; Moneycontrol answered 403 here, so its URL
// is UNVERIFIED (it fails open to zero items). A source that fails simply
// contributes no items.
export const RSS_SOURCES: RssSource[] = [
  {
    id: "livemint",
    name: "Livemint",
    url: "https://www.livemint.com/rss/markets",
  },
  {
    id: "economictimes",
    name: "Economic Times",
    url: "https://economictimes.indiatimes.com/markets/rssfeeds/1977021501.cms",
  },
  {
    id: "businesstoday",
    name: "Business Today",
    url: "https://www.businesstoday.in/rssfeeds?id=home",
  },
  {
    id: "moneycontrol",
    name: "Moneycontrol",
    url: "https://www.moneycontrol.com/rss/marketreports.xml",
  },
  {
    id: "googlenews",
    name: "Google News",
    url: "https://news.google.com/rss/search?q=NSE+stock+market&hl=en-IN&gl=IN&ceid=IN:en",
  },
];

const XML_ENTITIES: Record<string, string> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
};

/** Decode only predefined XML entities and numeric references; never resolve custom ones. */
function decodeEntities(text: string): string {
  return text.replace(/&(#x[0-9a-fA-F]+|#[0-9]+|[a-zA-Z][a-zA-Z0-9]*);/g, (match, body: string) => {
    if (body.startsWith("#")) {
      const hex = body[1] === "x" || body[1] === "X";
      const code = hex ? parseInt(body.slice(2), 16) : parseInt(body.slice(1), 10);
      if (!Number.isFinite(code) || code <= 0 || code > 0x10ffff) return match;
      try {
        return String.fromCodePoint(code);
      } catch {
        return match;
      }
    }
    return XML_ENTITIES[body] ?? match;
  });
}

/** Drop DOCTYPE/ENTITY declarations so custom entities can never expand. */
function stripDtd(xml: string): string {
  return xml
    .replace(/<!DOCTYPE[^[]*\[[\s\S]*?\]\s*>/gi, "")
    .replace(/<!DOCTYPE[^>]*>/gi, "")
    .replace(/<!ENTITY[\s\S]*?>/gi, "");
}

function stripTags(text: string): string {
  return text.replace(/<!--[\s\S]*?-->|<\/?[a-zA-Z][^>]*>/g, " ");
}

function cleanText(raw: string | undefined): string {
  if (!raw) return "";
  const cdata = raw.match(/<!\[CDATA\[([\s\S]*?)\]\]>/);
  let text = cdata ? cdata[1] : raw;
  text = stripTags(text);
  text = decodeEntities(text);
  text = stripTags(text);
  return text.replace(/\s+/g, " ").trim();
}

function extractTag(block: string, names: string[]): string | undefined {
  for (const name of names) {
    const match = block.match(
      new RegExp(`<${name}(?:\\s[^>]*)?>([\\s\\S]*?)</${name}>`, "i"),
    );
    if (match) return match[1];
  }
  return undefined;
}

function extractLink(block: string): string {
  const rssLink = block.match(/<link(?:\s[^>]*)?>([\s\S]*?)<\/link>/i);
  if (rssLink) return cleanText(rssLink[1]);

  const atomLinks = Array.from(block.matchAll(/<link\b([^>]*)\/?>/gi));
  const href = (attrs: string) => attrs.match(/href\s*=\s*["']([^"']+)["']/i)?.[1];
  const preferred = atomLinks.find(
    (m) => !/\brel\s*=\s*["'](self|enclosure|replies)["']/i.test(m[1]),
  );
  return cleanText(preferred ? href(preferred[1]) : atomLinks.map((m) => href(m[1])).find(Boolean));
}

function toIsoDate(raw: string | undefined): string {
  if (!raw) return "";
  const time = Date.parse(raw);
  return Number.isNaN(time) ? "" : new Date(time).toISOString();
}

function utf8ByteLength(text: string): number {
  if (typeof TextEncoder !== "undefined") return new TextEncoder().encode(text).length;
  return text.length;
}

/**
 * Parse an RSS 2.0 or Atom document into normalized items.
 * Items are deduped by link and capped; malformed input returns [].
 */
export function parseRssFeed(xml: string, source = "RSS"): RssItem[] {
  try {
    if (typeof xml !== "string" || xml.length === 0) return [];
    if (utf8ByteLength(xml) > RSS_MAX_BYTES) return [];

    const document = stripDtd(xml.replace(/^\uFEFF/, ""));
    const blocks = document.match(/<(item|entry)\b[\s\S]*?<\/\1>/gi) ?? [];

    const seen = new Set<string>();
    const items: RssItem[] = [];
    for (const block of blocks) {
      const url = extractLink(block);
      const title = cleanText(extractTag(block, ["title"]));
      if (!url || !title || seen.has(url)) continue;
      seen.add(url);

      const summary = cleanText(
        extractTag(block, ["description", "summary", "content:encoded", "content"]),
      );
      const publishedAt = toIsoDate(
        cleanText(extractTag(block, ["pubDate", "published", "updated", "dc:date"])),
      );

      items.push({
        id: url,
        title: title.slice(0, 300),
        summary: summary.slice(0, 500),
        source,
        url,
        publishedAt,
      });
      if (items.length >= RSS_MAX_ITEMS) break;
    }
    return items;
  } catch {
    return [];
  }
}

/** Fetch and parse one source with a bounded timeout; failures yield []. */
export async function fetchRssSource(
  source: RssSource,
  timeoutMs = RSS_FETCH_TIMEOUT_MS,
): Promise<RssItem[]> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(source.url, {
      signal: controller.signal,
      headers: {
        Accept: "application/rss+xml, application/atom+xml, application/xml, text/xml;q=0.9, */*;q=0.8",
      },
      cache: "no-store",
    });
    if (!response.ok) return [];
    return parseRssFeed(await response.text(), source.name);
  } catch {
    return [];
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Fetch every configured source in parallel with per-source caching.
 * One failing partner never removes another partner's items.
 */
export async function fetchMarketRss(options: { timeoutMs?: number } = {}): Promise<RssItem[]> {
  const results = await Promise.allSettled(
    RSS_SOURCES.map(async (source) => {
      const cacheKey = `rss:source:${source.id}`;
      const cached = cache.get<RssItem[]>(cacheKey);
      if (cached) return cached;

      const items = await fetchRssSource(source, options.timeoutMs);
      // Cache only successes: a transient failure retries on the next request.
      if (items.length > 0) cache.set(cacheKey, items, RSS_CACHE_TTL_SECONDS);
      return items;
    }),
  );

  const byLink = new Map<string, RssItem>();
  for (const result of results) {
    if (result.status !== "fulfilled") continue;
    for (const item of result.value) {
      if (item.url && !byLink.has(item.url)) byLink.set(item.url, item);
    }
  }

  return [...byLink.values()].sort(
    (a, b) => (Date.parse(b.publishedAt) || 0) - (Date.parse(a.publishedAt) || 0),
  );
}
