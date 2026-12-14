import {
  GainerDTO,
  DealDTO,
  MostActiveDTO,
  AdvanceDeclineDTO,
  CorporateInfoDTO,
  LoserDTO,
  VolumeGainerDTO,
  PriceBandHitterDTO,
  PriceBandHittersResponse,
  Week52HighStockDTO,
  Week52HighResponse,
} from "./dto";

export function normalizeGainers(raw: any): GainerDTO[] {
  // Handle nested structure with categories (NIFTY, BANKNIFTY, etc.)
  // Use the first available category's data, or fallback to direct data array
  let dataArray: any[] = [];

  if (raw?.NIFTY?.data) {
    dataArray = raw.NIFTY.data;
  } else if (raw?.allSec?.data) {
    dataArray = raw.allSec.data;
  } else if (Array.isArray(raw?.data)) {
    dataArray = raw.data;
  } else if (Array.isArray(raw)) {
    dataArray = raw;
  }

  return dataArray.map((r: any) => ({
    symbol: r.symbol,
    ltp: Number(r.ltp || 0),
    pChange: Number(r.perChange || r.pChange || 0),
  }));
}

export function normalizeDeals(raw: any): DealDTO[] {
  // Handle bulk deals structure: BULK_DEALS_DATA array
  let dataArray: any[] = [];

  if (raw?.BULK_DEALS_DATA) {
    dataArray = raw.BULK_DEALS_DATA;
  } else if (Array.isArray(raw?.data)) {
    dataArray = raw.data;
  } else if (Array.isArray(raw)) {
    dataArray = raw;
  }

  return dataArray.map((r: any) => ({
    symbol: r.symbol || "",
    quantity: Number(r.qty || r.quantity || 0),
    price: Number(r.watp || r.price || 0),
    clientName: r.clientName || r.client_name || r.client || "",
    buySell: r.buySell || "",
  }));
}

export function normalizeMostActive(raw: any): MostActiveDTO[] {
  // Handle most active data structure with lastPrice, totalTradedVolume, totalTradedValue
  const dataArray = Array.isArray(raw?.data) ? raw.data : (Array.isArray(raw) ? raw : []);

  return dataArray.map((r: any) => ({
    symbol: r.symbol || "",
    ltp: Number(r.lastPrice || r.ltp || 0),
    volume: Number(r.totalTradedVolume || r.volume || r.quantityTraded || 0),
    turnover: Number(r.totalTradedValue || r.turnover || 0),
    change: Number(r.change || 0),
    pChange: Number(r.pChange || r.perChange || 0),
    previousClose: Number(r.previousClose || 0),
  }));
}

export function normalizeLosers(raw: any): LoserDTO[] {
  // Handle nested structure with categories (NIFTY, BANKNIFTY, etc.)
  // Use the first available category's data, or fallback to direct data array
  let dataArray: any[] = [];

  if (raw?.NIFTY?.data) {
    dataArray = raw.NIFTY.data;
  } else if (raw?.allSec?.data) {
    dataArray = raw.allSec.data;
  } else if (Array.isArray(raw?.data)) {
    dataArray = raw.data;
  } else if (Array.isArray(raw)) {
    dataArray = raw;
  }

  return dataArray.map((r: any) => ({
    symbol: r.symbol,
    ltp: Number(r.ltp || 0),
    pChange: Number(r.perChange || r.pChange || 0),
  }));
}

export function normalizeCorporateInfo(raw: any): CorporateInfoDTO[] {
  return (raw?.data || []).map((r: any) => ({
    symbol: r.symbol,
    ltp: Number(r.ltp),
    pChange: Number(r.pChange),
  }));
}
export function normalizeAdvanceDecline(raw: any): AdvanceDeclineDTO[] {
  return (raw?.data || []).map((r: any) => ({
    symbol: r.symbol,
    ltp: Number(r.ltp),
    pChange: Number(r.pChange),
  }));
}

// ---- NSE mover endpoints (live-analysis-*) ----

const rows = (raw: any): any[] =>
  Array.isArray(raw?.data) ? raw.data : Array.isArray(raw) ? raw : [];
const num = (v: unknown): number => {
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
};
const str = (v: unknown): string => (typeof v === "string" ? v : v == null ? "" : String(v));

export function normalizeVolumeGainers(raw: any): VolumeGainerDTO[] {
  return rows(raw).map((r: any) => ({
    symbol: str(r.symbol),
    companyName: str(r.companyName),
    volume: str(r.volume),
    week1AvgVolume: num(r.week1AvgVolume),
    week1volChange: num(r.week1volChange),
    week2AvgVolume: num(r.week2AvgVolume),
    week2volChange: num(r.week2volChange),
    ltp: num(r.ltp),
    pChange: num(r.pChange),
    turnover: str(r.turnover),
  }));
}

const priceBandRow = (r: any): PriceBandHitterDTO => ({
  symbol: str(r.symbol),
  series: str(r.series),
  nearWKH: num(r.nearWKH),
  nearWKL: num(r.nearWKL),
  ltp: num(r.ltp),
  change: num(r.change),
  pChange: num(r.pChange),
  priceBand: r.priceBand,
  highPrice: num(r.highPrice),
  lowPrice: num(r.lowPrice),
  yearHigh: num(r.yearHigh),
  yearLow: num(r.yearLow),
  totalTradedVol: str(r.totalTradedVol),
  turnover: str(r.turnover),
  totalTradedVolcsv: num(r.totalTradedVolcsv),
  turnovercsv: num(r.turnovercsv),
});

export function normalizePriceBandHitters(raw: any): PriceBandHittersResponse {
  const list = (v: any): any[] => (Array.isArray(v) ? v : Array.isArray(v?.data) ? v.data : []);
  const upper = list(raw?.upper?.AllSec ?? raw?.upper);
  const lower = list(raw?.lower);
  const both = list(raw?.both);
  const count = raw?.count ?? {};

  return {
    upper: upper.map(priceBandRow),
    lower: lower.map(priceBandRow),
    both: both.map(priceBandRow),
    // Repo convention: flat endpoint payloads expose a `data` array.
    data: [...upper, ...lower, ...both].map(priceBandRow),
    count: {
      TOTAL: num(count.TOTAL),
      UPPER: num(count.UPPER),
      LOWER: num(count.LOWER),
      BOTH: num(count.BOTH),
    },
  };
}

// The 52-week high page splits across two endpoints: the count endpoint
// returns {high, low}; the data endpoint returns {high, data, timestamp}.
export function normalize52WeekHigh(countRaw: any, dataRaw?: any): Week52HighResponse {
  const optNum = (v: unknown): number | null => {
    if (v == null || v === "") return null;
    const n = Number(v);
    return Number.isFinite(n) ? n : null;
  };
  const data: Week52HighStockDTO[] = rows(dataRaw).map((r: any) => ({
    symbol: str(r.symbol),
    companyName: str(r.comapnyName ?? r.companyName),
    series: str(r.series),
    ltp: num(r.ltp),
    change: num(r.change),
    pChange: num(r.pChange),
    nearWKH: num(r.nearWKH),
    nearWKL: num(r.nearWKL),
    new52WHL: num(r.new52WHL),
    prev52WHL: num(r.prev52WHL),
    prevClose: optNum(r.prevClose),
    prevHLDate: r.prevHLDate == null || r.prevHLDate === "-" ? null : str(r.prevHLDate),
  }));
  const timestamp = dataRaw?.timestamp ?? countRaw?.timestamp;
  return {
    high: num(countRaw?.high ?? dataRaw?.high),
    low: num(countRaw?.low),
    data,
    ...(timestamp ? { timestamp: str(timestamp) } : {}),
  };
}

