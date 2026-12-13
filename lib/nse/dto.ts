export type GainerDTO = {
  symbol: string;
  ltp: number;
  pChange: number;
};

export type LoserDTO = {
  symbol: string;
  ltp: number;
  pChange: number;
};

export type DealDTO = {
  symbol: string;
  quantity: number;
  price: number;
  clientName?: string;
  buySell?: string;
};

export type MostActiveDTO = {
  symbol: string;
  ltp: number;
  volume: number;
  turnover: number;
  change?: number;
  pChange?: number;
  previousClose?: number;
};
export type CorporateInfoDTO = {
  symbol: string;
  ltp: number;
  pChange: number;
};

export type AdvanceDeclineDTO = {
  symbol: string;
  ltp: number;
  pChange: number;
};

// NSE mover endpoints (/api/live-analysis-*). Volume/turnover keep NSE's
// formatted strings ("221.74 L", "1,753.99 Cr"); numerics stay numbers.
export type VolumeGainerDTO = {
  symbol: string;
  companyName: string;
  volume: string;
  week1AvgVolume: number;
  week1volChange: number;
  week2AvgVolume: number;
  week2volChange: number;
  ltp: number;
  pChange: number;
  turnover: string;
};

export type PriceBandHitterDTO = {
  symbol: string;
  series: string;
  nearWKH: number;
  nearWKL: number;
  ltp: number;
  change: number;
  pChange: number;
  priceBand: unknown;
  highPrice: number;
  lowPrice: number;
  yearHigh: number;
  yearLow: number;
  totalTradedVol: string;
  turnover: string;
  totalTradedVolcsv: number;
  turnovercsv: number;
};

export type Week52HighStockDTO = {
  symbol: string;
  companyName: string;
  series: string;
  ltp: number;
  change: number;
  pChange: number;
  nearWKH: number;
  nearWKL: number;
  new52WHL: number;
  prev52WHL: number;
  prevClose: number | null;
  prevHLDate: string | null;
};

export type PriceBandHittersResponse = {
  upper: PriceBandHitterDTO[];
  lower: PriceBandHitterDTO[];
  both: PriceBandHitterDTO[];
  // Repo convention: flat endpoint payloads also expose a merged `data` array.
  data?: PriceBandHitterDTO[];
  count: { TOTAL?: number; UPPER?: number; LOWER?: number; BOTH?: number };
};

export type Week52HighResponse = {
  high: number;
  low: number;
  data: Week52HighStockDTO[];
  timestamp?: string;
};

export interface FinancialStatusDTO {
  from_date: string;
  to_date: string;
  to_date_MonYr: string;
  series: string;
  expenditure: string;
  totalIncome: string;
  audited: string;
  cumulative: string;
  consolidated: string;
  eps: string;
  reProLossBefTax: string;
  netProLossAftTax: string;
  re_broadcast_timestamp: string;
}

export interface CorpEventDTO {
  bm_symbol: string;
  bm_date: string;
  bm_purpose: string;
  bm_desc: string;
  sm_indusrty: string;
  bm_timestamp: string;
  sm_name: string;
  sm_isin: string;
  bm_dt: string;
  bm_timestamp_full: string;
  bm_an_seq_id: string;
  bm_attachment: string;
}

export interface CorporateAnnouncementDTO {
  symbol: string;
  desc: string;
  dt: string;
  attchmntFile: string;
  sm_name: string;
  sm_isin: string;
  an_dt: string;
  sort_date: string;
  seq_id: string | null;
  smIndustry: string;
  attchmntText: string;
  exchdisstime: string;
  fileSize: string;
  hasXbrl: boolean;
}

export interface CorpActionDTO {
  subject: string;
  symbol: string;
  series: string;
  faceVal: string;
  exDate: string;
  recDate: string;
  comp: string;
  isin: string;
}