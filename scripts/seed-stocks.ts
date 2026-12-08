if (!process.env.DATABASE_URL) {
  process.env.DATABASE_URL = 'postgresql://postgres:postgres@localhost:5432/tradenext';
}
// Dynamic import so the fallback URL above is set before lib/prisma resolves it.
const { db8 } = await import('../lib/prisma');
const { closeDb } = await import('./close-db');

const nifty50Stocks = [
  'ADANIENT', 'ADANIPORTS', 'APOLLOHOSP', 'ASIANPAINT', 'AXISBANK',
  'BAJAJ-AUTO', 'BAJAJFINSV', 'BAJFINANCE', 'BEL', 'BHARTIARTL',
  'BPCL', 'BRITANNIA', 'CIPLA', 'COALINDIA', 'DRREDDY',
  'EICHERMOT', 'ETERNAL', 'GRASIM', 'HCLTECH', 'HDFCBANK',
  'HDFCLIFE', 'HINDALCO', 'HINDUNILVR', 'HINDZINC', 'ICICIBANK', 'INDIGO',
  'INFY', 'ITC', 'JIOFIN', 'JSWSTEEL', 'KOTAKBANK',
  'LT', 'M&M', 'MARUTI', 'MAXHEALTH', 'NESTLEIND',
  'NTPC', 'ONGC', 'POWERGRID', 'RELIANCE', 'SBILIFE',
  'SBIN', 'SHRIRAMFIN', 'SUNPHARMA', 'TATACONSUM', 'TATASTEEL',
  'TCS', 'TECHM', 'TITAN', 'TMPV', 'TRENT',
  'ULTRACEMCO', 'WIPRO', 'ZYDUSLIFE', 'FEDERALBANK', 'GODREJCP',
  'TATAMOTORS', 'APOLLOTYRE', 'HAVELLS', 'SIEMENS', 'MUTHOOTFIN',
  'PVRINOX', 'DLF', 'ADITYABIRLA', 'LODHA', 'TATAPOWER',
  'NMDC', 'VEDL', 'HAL', 'BEL', 'CONCOR'
];

const basePrice: Record<string, number> = {
  'ADANIENT': 2200, 'ADANIPORTS': 1500, 'APOLLOHOSP': 7700, 'ASIANPAINT': 2400, 'AXISBANK': 1400,
  'BAJAJ-AUTO': 10000, 'BAJAJFINSV': 2000, 'BAJFINANCE': 1000, 'BEL': 430, 'BHARTIARTL': 1900,
  'BPCL': 380, 'BRITANNIA': 5200, 'CIPLA': 1340, 'COALINDIA': 430, 'DRREDDY': 1300,
  'EICHERMOT': 8000, 'ETERNAL': 250, 'GRASIM': 2850, 'HCLTECH': 1370, 'HDFCBANK': 900,
  'HDFCLIFE': 730, 'HINDALCO': 930, 'HINDUNILVR': 2370, 'HINDZINC': 620, 'ICICIBANK': 1390, 'INDIGO': 4900,
  'INFY': 1280, 'ITC': 315, 'JIOFIN': 255, 'JSWSTEEL': 1270, 'KOTAKBANK': 420,
  'LT': 4250, 'M&M': 3450, 'MARUTI': 15000, 'MAXHEALTH': 1080, 'NESTLEIND': 1320,
  'NTPC': 380, 'ONGC': 275, 'POWERGRID': 305, 'RELIANCE': 1400, 'SBILIFE': 2070,
  'SBIN': 1195, 'SHRIRAMFIN': 1080, 'SUNPHARMA': 1760, 'TATACONSUM': 1170, 'TATASTEEL': 212,
  'TCS': 2580, 'TECHM': 1350, 'TITAN': 4300, 'TMPV': 380, 'TRENT': 3900,
  'ULTRACEMCO': 13000, 'WIPRO': 200, 'ZYDUSLIFE': 680, 'FEDERALBANK': 180, 'GODREJCP': 1200,
  'TATAMOTORS': 750, 'APOLLOTYRE': 280, 'HAVELLS': 1450, 'SIEMENS': 5200, 'MUTHOOTFIN': 1400,
  'PVRINOX': 1450, 'DLF': 750, 'ADITYABIRLA': 280, 'LODHA': 280, 'TATAPOWER': 380,
  'NMDC': 240, 'VEDL': 350, 'HAL': 4200, 'CONCOR': 850
};

function randomPrice(base: number): number {
  const variance = (Math.random() - 0.5) * 0.1;
  return Math.round(base * (1 + variance) * 100) / 100;
}

function generateDailyPrices(ticker: string, days: number = 90) {
  const prices = [];
  const base = basePrice[ticker] || 1000;
  let currentPrice = base;
  const today = new Date();

  for (let i = days; i >= 0; i--) {
    const date = new Date(today);
    date.setDate(date.getDate() - i);
    
    if (date.getDay() === 0 || date.getDay() === 6) continue;
    
    const change = (Math.random() - 0.48) * 0.03;
    currentPrice = currentPrice * (1 + change);
    
    const open = randomPrice(currentPrice * 0.99);
    const high = randomPrice(currentPrice * 1.02);
    const low = randomPrice(currentPrice * 0.98);
    const close = currentPrice;
    const volume = Math.floor(Math.random() * 5000000) + 500000;
    const vwap = randomPrice(currentPrice);

    prices.push({
      ticker,
      tradeDate: date,
      open,
      high,
      low,
      close,
      volume,
      vwap
    });
  }

  return prices;
}

async function main() {
  console.log('Adding sample stock data...');
  
  const existingTickers = await db8.orm.public.DailyPrice.select('ticker').distinct('ticker').all();
  const existing = new Set(existingTickers.map(t => t.ticker));

  let added = 0;
  for (const ticker of nifty50Stocks) {
    if (existing.has(ticker)) {
      console.log(`  Skipping ${ticker} (already exists)`);
      continue;
    }

    const prices = generateDailyPrices(ticker);
    
    for (const price of prices) {
      const { ticker: priceTicker, tradeDate, ...values } = price;
      const row = {
        open: String(values.open),
        high: String(values.high),
        low: String(values.low),
        close: String(values.close),
        vwap: String(values.vwap),
        volume: BigInt(values.volume),
      };
      await db8.orm.public.DailyPrice.upsert({
        create: { ticker: priceTicker, tradeDate, ...row },
        update: row,
      });
    }
    
    console.log(`  Added ${ticker} with ${prices.length} days of data`);
    added++;
  }

  const totalStocks = await db8.orm.public.DailyPrice.select('ticker').distinct('ticker').all();

  console.log(`\nDone! Added ${added} new stocks. Total unique stocks: ${totalStocks.length}`);
}

main()
  .catch(console.error)
  .finally(async () => {
    await closeDb();
  });

export {};
