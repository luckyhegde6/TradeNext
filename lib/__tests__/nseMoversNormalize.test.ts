import {
  normalizeVolumeGainers,
  normalizePriceBandHitters,
  normalize52WeekHigh,
} from "@/lib/nse/normalize";

describe("normalizeVolumeGainers", () => {
  it("maps the verified NSE shape", () => {
    const raw = {
      data: [
        {
          symbol: "ABC",
          companyName: "ABC Ltd",
          volume: "221.74 L",
          week1AvgVolume: 1000,
          week1volChange: 12.5,
          week2AvgVolume: 900,
          week2volChange: 8.1,
          ltp: 123.45,
          pChange: 4.2,
          turnover: "1,753.99 Cr",
        },
      ],
      timestamp: "13-Dec-2026 10:00:00",
    };

    expect(normalizeVolumeGainers(raw)).toEqual([
      {
        symbol: "ABC",
        companyName: "ABC Ltd",
        volume: "221.74 L",
        week1AvgVolume: 1000,
        week1volChange: 12.5,
        week2AvgVolume: 900,
        week2volChange: 8.1,
        ltp: 123.45,
        pChange: 4.2,
        turnover: "1,753.99 Cr",
      },
    ]);
  });

  it("returns [] for empty or malformed payloads", () => {
    expect(normalizeVolumeGainers(null)).toEqual([]);
    expect(normalizeVolumeGainers({})).toEqual([]);
    expect(normalizeVolumeGainers({ data: "nope" })).toEqual([]);
  });

  it("never throws on rows with missing fields", () => {
    const [row] = normalizeVolumeGainers({ data: [{ symbol: "XYZ" }] });
    expect(row.symbol).toBe("XYZ");
    expect(row.ltp).toBe(0);
    expect(row.volume).toBe("");
  });
});

describe("normalizePriceBandHitters", () => {
  const row = {
    symbol: "ABC",
    series: "EQ",
    nearWKH: 10.5,
    nearWKL: 5,
    ltp: "123.45",
    change: "3.45",
    pChange: "2.88",
    priceBand: "20",
    highPrice: 124,
    lowPrice: 120,
    yearHigh: 200,
    yearLow: 90,
    totalTradedVol: "1,00,000",
    turnover: "1,23,45,678",
    totalTradedVolcsv: 100000,
    turnovercsv: 98765432,
  };

  it("maps the verified nested shape and coerces numeric strings", () => {
    const result = normalizePriceBandHitters({
      upper: { AllSec: { data: [row], timestamp: "x", indetifier: "y", count: 1 }, SecGtr20: {}, SecLwr20: {} },
      count: { TOTAL: 1, UPPER: 1, LOWER: 0, BOTH: 0 },
      lower: [],
      both: [],
    });

    expect(result.upper).toHaveLength(1);
    expect(result.upper[0]).toMatchObject({ symbol: "ABC", ltp: 123.45, change: 3.45, pChange: 2.88 });
    expect(typeof result.upper[0].ltp).toBe("number");
    expect(result.data).toHaveLength(1);
    expect(result.count).toEqual({ TOTAL: 1, UPPER: 1, LOWER: 0, BOTH: 0 });
  });

  it("merges upper/lower/both rows into data", () => {
    const result = normalizePriceBandHitters({
      upper: { AllSec: { data: [row] } },
      lower: [{ ...row, symbol: "LOW" }],
      both: [{ ...row, symbol: "BOTH" }],
    });
    expect(result.data?.map((r) => r.symbol)).toEqual(["ABC", "LOW", "BOTH"]);
    expect(result.lower[0].symbol).toBe("LOW");
  });

  it("returns empty shape for malformed payloads", () => {
    const result = normalizePriceBandHitters(null);
    expect(result.upper).toEqual([]);
    expect(result.data).toEqual([]);
    expect(result.count).toEqual({ TOTAL: 0, UPPER: 0, LOWER: 0, BOTH: 0 });
  });
});

describe("normalize52WeekHigh", () => {
  // Rows pasted from a real GET /api/live-analysis-data-52weekhighstock payload
  // (2026-12-11): note NSE's `comapnyName` typo, string prevClose, and
  // prevHLDate "-" for a stock with no previous high/low date.
  const payload = {
    high: 81,
    timestamp: "11-Dec-2026 16:00:00",
    data: [
      { change: 3.2, comapnyName: "ABC Ltd", ltp: 120.4, nearWKH: 99.1, nearWKL: 1.2, new52WHL: 121, pChange: 2.73, prev52WHL: 118.5, prevClose: "117.21", prevHLDate: "10-Dec-2026", series: "EQ", symbol: "ABC" },
      { change: 1.1, comapnyName: "Zero Prev Ltd", ltp: 55.1, nearWKH: 98, nearWKL: 2, new52WHL: 56, pChange: 2.04, prev52WHL: 0, prevClose: "54.00", prevHLDate: "09-Dec-2026", series: "BE", symbol: "ZEROP" },
      { change: 0.4, comapnyName: "No Date Ltd", ltp: 31.2, nearWKH: 97, nearWKL: 3, new52WHL: 31.5, pChange: 1.3, prev52WHL: 30, prevClose: "n/a", prevHLDate: "-", series: "ST", symbol: "NODATE" },
      { change: -0.2, comapnyName: "Sme Ltd", ltp: 9.8, nearWKH: 96, nearWKL: 4, new52WHL: 10, pChange: -2, prev52WHL: 9.5, prevClose: "10.00", prevHLDate: "08-Dec-2026", series: "SM", symbol: "SME" },
    ],
  };

  it("maps the verified data shape, keeps every row and NSE order", () => {
    const result = normalize52WeekHigh({ high: 81, low: 3 }, payload);

    expect(result.high).toBe(81);
    expect(result.low).toBe(3);
    expect(result.timestamp).toBe("11-Dec-2026 16:00:00");
    expect(result.data.map((r) => r.symbol)).toEqual(["ABC", "ZEROP", "NODATE", "SME"]);
    expect(result.data[0]).toMatchObject({
      symbol: "ABC",
      companyName: "ABC Ltd",
      series: "EQ",
      ltp: 120.4,
      pChange: 2.73,
      prev52WHL: 118.5,
      prevClose: 117.21,
      prevHLDate: "10-Dec-2026",
    });
    expect(result.data[0]).not.toHaveProperty("comapnyName");
  });

  it("keeps prev52WHL 0 and maps '-' / unparseable prevClose", () => {
    const result = normalize52WeekHigh({}, payload);
    expect(result.data[1].prev52WHL).toBe(0);
    expect(result.data[2].prevHLDate).toBeNull();
    expect(result.data[2].prevClose).toBeNull();
  });

  it("keeps companyName when the payload is already correct", () => {
    const result = normalize52WeekHigh({}, { data: [{ comapnyName: undefined, companyName: "Correct" }] });
    expect(result.data[0].companyName).toBe("Correct");
    expect(result.timestamp).toBeUndefined();
  });

  it("never throws on malformed payloads", () => {
    expect(normalize52WeekHigh(null)).toEqual({ high: 0, low: 0, data: [] });
    expect(normalize52WeekHigh({ high: "x" }, { data: [{}] }).data[0]).toMatchObject({ symbol: "", pChange: 0, prevClose: null });
  });
});
