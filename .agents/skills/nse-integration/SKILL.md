---
name: nse-integration
description: Workflow for integrating with NSE India stock market APIs and TradingView - use nseFetch, caching, type safety, historical data, and backtest chain
metadata:
  audience: developers
  workflow: api-integration
---

# NSE API Integration Skill

Workflow for integrating with NSE (National Stock Exchange of India) APIs and TradingView.

## NSE API Pattern

```typescript
import { nseFetch } from "@/lib/nse-client";

// Use nseFetch for all NSE API calls
const data = await nseFetch("/api/endpoint", "?param=value");
```

## Type Safety

Always cast external API responses to `unknown` first, then narrow:

```typescript
const rawData = await nseFetch("/api/NextApi/GetQuote", qs) as unknown;
const data = rawData as { metaData?: any };

// Then parse safely
const price = parseFloat(data.metaData?.lastPrice || 0);
```

## Caching

Use the centralized cache system:

```typescript
import { enhancedCache, nseCache } from "@/lib/enhanced-cache";

const cacheConfig = nseCache.stockQuote(symbol);
const data = await enhancedCache.getWithCache(cacheConfig, fetchFn);
```

## Error Handling

Always log with context and return safe defaults:

```typescript
try {
  return await fetchQuote();
} catch (e) {
  logger.error({ msg: 'Failed to fetch quote', symbol, error: e });
  return null;
}
```

---

## Verified mover endpoints (2026-12-13)

Verified live in Chrome DevTools on **www.nseindia.in**. The repo client targets
**www.nseindia.com** (`NSE_BASE` in `lib/nse-client.ts`) and callers pass only paths/query
strings, so a host mismatch surfaces as a fetch failure, not a code change.

| NSE endpoint | Repo route | Shape | Key fields |
|---|---|---|---|
| `/api/live-analysis-volume-gainers` | `/api/nse/volume-gainers` | `{ data: Row[], timestamp }` | `symbol`, `companyName`, `volume` (string, e.g. `"221.74 L"`), `week1AvgVolume`, `week1volChange`, `week2AvgVolume`, `week2volChange`, `ltp`, `pChange`, `turnover` (string, e.g. `"1,753.99 Cr"`) |
| `/api/live-analysis-price-band-hitter` | `/api/nse/price-band-hitters` | `{ upper: { AllSec: { data: Row[] }, … }, count: { TOTAL, UPPER, LOWER, BOTH }, lower, both }` | `symbol`, `series`, `nearWKH`, `nearWKL`, `ltp`/`change`/`pChange` (numeric strings → numbers), `priceBand`, `highPrice`, `lowPrice`, `yearHigh`, `yearLow`, `totalTradedVol`, `turnover`, `totalTradedVolcsv`, `turnovercsv` |
| `/api/live-analysis-52weekhighstock` (counts) + `/api/live-analysis-data-52weekhighstock` (rows) | `/api/nse/52-week-high` | counts `{ high, low }`; rows `{ high, data: Row[], timestamp }` | `change`, `comapnyName` (NSE typo → normalized `companyName`), `ltp`, `nearWKH`, `nearWKL`, `new52WHL`, `pChange`, `prev52WHL`, `prevClose` (string → number/null), `prevHLDate` (`"-"` → null), `series`, `symbol` |

Normalizers live in `lib/nse/normalize.ts` (`normalizeVolumeGainers`,
`normalizePriceBandHitters`, `normalize52WeekHigh`) and never throw on missing fields.

---

## NSE Historical Data (Backtest + MCP)

### Endpoint
```
GET /api/historicalOR/generateSecurityWiseHistoricalData
  ?from=DD-MM-YYYY&to=DD-MM-YYYY&symbol=SYMBOL&type=priceVolumeDeliverable&series=ALL
```

### Fetcher (in `lib/nse-api.ts`, never call NSE from client)
```typescript
import { fetchSecurityWiseHistoricalData, securityWiseBarsToOHLCV } from "@/lib/nse-api";

const rows = await fetchSecurityWiseHistoricalData(symbol, "01-01-2021", "31-12-2025");
const bars = securityWiseBarsToOHLCV(rows, symbol);  // sorts by timestamp
```

### Response Fields (`SecurityWiseHistoricalRow`, all optional — validate)
`CH_SYMBOL`, `CH_SERIES` (EQ|BL), `mTIMESTAMP`/`CH_TIMESTAMP` (date), `CH_OPENING_PRICE`, `CH_HIGH_PRICE`, `CH_LOW_PRICE`, `CH_CLOSING_PRICE`, `CH_PREVIOUS_CLOSE_PRICE`, `VWAP`, `CH_TOT_TRADED_QTY`, `CH_TOT_TRADED_VAL`, `CH_TOTAL_TRADES`, `COP_DELIV_QTY`, `COP_DELIV_PERC`, optional `CA` (corporate actions array).

### Backtest Data Chain (ALWAYS use — never hit NSE directly for backtests)
```typescript
import { getBacktestData } from "@/lib/services/backtestDataService";

const { bars, dataSource } = await getBacktestData(symbol, fromDate, toDate);
// dataSource: "memory" (24h) | "db" (backtest_history temp table) | "daily_prices" (main, read-only) | "nse"
```

### Rules
- **NEVER write NSE-fetched bars to main `daily_prices`** — temp table `backtest_history` only (age-pruned at 30d).
- Memory `historicalCache` TTL 24h; temp-table unique key `[symbol, fromDate, toDate, series]`.
- MCP function `getHistoricalData` reuses `getBacktestData()` — one shared data path.

---

## TradingView Screener Integration

TradingView provides a public screener API for NSE stocks.

### API Endpoint
```
POST https://scanner.tradingview.com/india/scan?label-product=screener-stock
```

### Working Fields (Tested March 2026)
```typescript
const columns = [
  "name",           // Stock name
  "close",          // Current price
  "change",         // Price change
  "volume",         // Trading volume
  "market_cap_basic", // Market capitalization
  "price_earnings_ttm", // P/E ratio
  "dividend_yield_recent", // Dividend yield %
  "sector",         // Industry sector
  "industry",       // Specific industry
  "price_book_ratio", // P/B ratio
  "relative_volume_10d_calc", // Relative volume
  "return_on_equity_fq", // ROE %
  "debt_to_equity_fq", // D/E ratio
];
```

### Invalid Fields (Do NOT Use)
- `perf.W`, `perf.M` (performance metrics)
- `beta_1_year`, `beta`
- `technical_rating`
- `change_percent`

### Response Mapping
When mapping column indices, use 0-based indexing:
```typescript
return {
  symbol: item.s,
  name: getVal(0),           // index 0
  close: item.d[1],          // index 1
  change: item.d[2],         // index 2
  volume: item.d[3],         // index 3
  market_cap: item.d[4],     // index 4
  pe: item.d[5],             // index 5
  // etc.
};
```

### Usage in Screener
```typescript
import { scanStocks } from "@/lib/services/tradingview-service";

// Fetch directly from TradingView
const stocks = await scanStocks({
  filter: [{ left: "exchange", operation: "equal", right: "NSE" }],
  range: { from: 0, to: 2000 },
});
```

### Common Issues
1. **Unknown field errors**: Check that field names are correct (case-sensitive)
2. **Empty data**: The API may reject requests with too many columns
3. **CORS**: Works from server-side, not directly from browser
