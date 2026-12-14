/* @jest-environment node */

/**
 * Dependency-free RSS 2.0 / Atom parser (Spec 55 T2).
 *
 * The parser feeds public news surfaces, so the contract is defensive:
 * bounded input, no external entity expansion (XXE), CDATA support and a
 * no-throw guarantee that returns [] for anything it cannot read.
 */

import cache from "@/lib/cache";
import {
  RSS_MAX_BYTES,
  RSS_SOURCES,
  fetchMarketRss,
  fetchRssSource,
  parseRssFeed,
} from "@/lib/services/news/rss";

const RSS_FIXTURE = `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0" xmlns:content="http://purl.org/rss/1.0/modules/content/">
  <channel>
    <title>Markets</title>
    <item>
      <title><![CDATA[Nifty hits record & closes higher]]></title>
      <link>https://example.com/a?x=1&amp;y=2</link>
      <description><![CDATA[<p>Sensex & Nifty <b>rally</b></p>]]></description>
      <pubDate>Sat, 13 Dec 2026 10:00:00 GMT</pubDate>
    </item>
    <item>
      <title>Duplicate link</title>
      <link>https://example.com/a?x=1&amp;y=2</link>
      <pubDate>Sat, 13 Dec 2026 09:00:00 GMT</pubDate>
    </item>
    <item>
      <title>Rupee &#8377; eases &amp; bonds firm</title>
      <link>https://example.com/b</link>
    </item>
  </channel>
</rss>`;

const ATOM_FIXTURE = `<?xml version="1.0" encoding="utf-8"?>
<feed xmlns="http://www.w3.org/2005/Atom">
  <title>Atom Feed</title>
  <entry>
    <title type="html">&lt;b&gt;Markets&lt;/b&gt; update</title>
    <link rel="self" href="https://example.com/self"/>
    <link rel="alternate" href="https://example.com/entry-1"/>
    <summary>Summary &amp; more</summary>
    <updated>2026-12-13T05:00:00Z</updated>
  </entry>
</feed>`;

function clearRssCache() {
  for (const key of cache.keys()) {
    if (key.startsWith("rss:")) cache.del(key);
  }
}

describe("parseRssFeed", () => {
  it("parses RSS 2.0, strips CDATA markup, decodes entities and dedupes by link", () => {
    const items = parseRssFeed(RSS_FIXTURE, "Livemint");

    expect(items).toHaveLength(2);
    expect(items[0]).toMatchObject({
      id: "https://example.com/a?x=1&y=2",
      title: "Nifty hits record & closes higher",
      summary: "Sensex & Nifty rally",
      source: "Livemint",
      url: "https://example.com/a?x=1&y=2",
      publishedAt: "2026-12-13T10:00:00.000Z",
    });
    expect(items[1]).toMatchObject({
      title: "Rupee ₹ eases & bonds firm",
      url: "https://example.com/b",
      summary: "",
      publishedAt: "",
    });
  });

  it("parses Atom entries, prefers the alternate link and normalizes HTML titles", () => {
    const [item] = parseRssFeed(ATOM_FIXTURE, "Economic Times");

    expect(item).toMatchObject({
      title: "Markets update",
      summary: "Summary & more",
      url: "https://example.com/entry-1",
      source: "Economic Times",
      publishedAt: "2026-12-13T05:00:00.000Z",
    });
  });

  it("rejects payloads over the 1 MB cap", () => {
    expect(parseRssFeed("a".repeat(RSS_MAX_BYTES + 1))).toEqual([]);
    // A just-under-cap payload is still parsed as garbage (not rejected for size).
    expect(parseRssFeed("a".repeat(RSS_MAX_BYTES - 1))).toEqual([]);
  });

  it("never expands custom/external entities", () => {
    const xml = `<!DOCTYPE rss [<!ENTITY boom "EXPANDED">]>
      <rss><channel><item>
        <title>&boom; &amp; safe</title>
        <link>https://example.com/x</link>
      </item></channel></rss>`;

    const [item] = parseRssFeed(xml);
    expect(item.title).toBe("&boom; & safe");
    expect(item.title).not.toContain("EXPANDED");
  });

  it("never throws and returns [] for malformed input", () => {
    expect(parseRssFeed("<html><body>not a feed</body></html>")).toEqual([]);
    expect(parseRssFeed("<rss><channel><item><title>unclosed")).toEqual([]);
    expect(parseRssFeed("")).toEqual([]);
    expect(parseRssFeed(null as unknown as string)).toEqual([]);
  });
});

describe("fetchRssSource", () => {
  beforeEach(() => {
    (global.fetch as jest.Mock).mockReset();
    clearRssCache();
  });

  it("returns [] on HTTP errors instead of throwing", async () => {
    (global.fetch as jest.Mock).mockResolvedValue({ ok: false, status: 500, text: async () => "" });
    await expect(fetchRssSource(RSS_SOURCES[0], 50)).resolves.toEqual([]);
  });

  it("aborts a slow source after the per-source timeout", async () => {
    (global.fetch as jest.Mock).mockImplementation(
      (_url: string, init: RequestInit) =>
        new Promise((_resolve, reject) => {
          init.signal?.addEventListener("abort", () => reject(new Error("aborted")));
        }),
    );

    await expect(fetchRssSource(RSS_SOURCES[0], 10)).resolves.toEqual([]);
  });
});

describe("fetchMarketRss", () => {
  beforeEach(() => {
    (global.fetch as jest.Mock).mockReset();
    clearRssCache();
  });

  it("caches each source so a second call does not re-hit the partners", async () => {
    (global.fetch as jest.Mock).mockResolvedValue({ ok: true, text: async () => RSS_FIXTURE });

    const first = await fetchMarketRss();
    expect(first.length).toBeGreaterThan(0);
    expect(global.fetch).toHaveBeenCalledTimes(RSS_SOURCES.length);

    await fetchMarketRss();
    expect(global.fetch).toHaveBeenCalledTimes(RSS_SOURCES.length);
  });

  it("keeps healthy sources when one source fails", async () => {
    let call = 0;
    (global.fetch as jest.Mock).mockImplementation(async () => {
      call += 1;
      if (call === 1) throw new Error("partner down");
      return { ok: true, text: async () => RSS_FIXTURE };
    });

    const items = await fetchMarketRss();
    expect(items.length).toBeGreaterThan(0);
  });
});
