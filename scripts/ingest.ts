// quick script (one-off)
import { closeDb } from './close-db';
import { dynamicRawQuery } from '../lib/db-raw';

await dynamicRawQuery(`CREATE EXTENSION IF NOT EXISTS timescaledb CASCADE;`);
await dynamicRawQuery(`SELECT create_hypertable('daily_prices', 'trade_date', if_not_exists => TRUE);`);
await closeDb();
