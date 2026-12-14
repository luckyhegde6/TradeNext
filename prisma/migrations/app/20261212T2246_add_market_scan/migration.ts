#!/usr/bin/env -S node
import type { Contract as End } from '../../snapshots/4f4b7c0c74d723b466877078bc4d370f07dc8d80a1209832f12bbb805119627d/contract';
import endContract from '../../snapshots/4f4b7c0c74d723b466877078bc4d370f07dc8d80a1209832f12bbb805119627d/contract.json' with { type: 'json' };
import type { Contract as Start } from '../../snapshots/b2e1318e62c3a8ec7dc98cad98e93157cbf4c5388aa654d9c3db4a6268d7e98c/contract';
import startContract from '../../snapshots/b2e1318e62c3a8ec7dc98cad98e93157cbf4c5388aa654d9c3db4a6268d7e98c/contract.json' with { type: 'json' };
import {
  Migration,
  MigrationCLI,
  col,
  fn,
  lit,
  primaryKey,
  sql,
} from '@prisma/orm-postgres/migration';

export default class M extends Migration<Start, End> {
  override readonly startContractJson = startContract;
  override readonly endContractJson = endContract;

  override get operations() {
    return [
      this.createTable({
        schema: 'public',
        table: 'market_scan_items',
        columns: [
          col('added', 'bool', {
            notNull: true,
            default: lit(false),
            codecRef: { codecId: 'pg/bool@1' },
          }),
          col('analysisMode', 'text', { codecRef: { codecId: 'pg/text@1' } }),
          col('category', 'text', { notNull: true, codecRef: { codecId: 'pg/text@1' } }),
          col('companyName', 'text', { codecRef: { codecId: 'pg/text@1' } }),
          col('confidence', 'float8', { codecRef: { codecId: 'pg/float8@1' } }),
          col('createdAt', 'timestamp(3)', {
            notNull: true,
            default: fn(sql`now()`),
            codecRef: { codecId: 'pg/timestamp-date@1', typeParams: { precision: 3 } },
          }),
          col('id', 'text', { notNull: true, codecRef: { codecId: 'pg/text@1' } }),
          col('ltp', 'float8', { codecRef: { codecId: 'pg/float8@1' } }),
          col('pChange', 'float8', { codecRef: { codecId: 'pg/float8@1' } }),
          col('posted', 'bool', {
            notNull: true,
            default: lit(false),
            codecRef: { codecId: 'pg/bool@1' },
          }),
          col('predictionStatus', 'text', {
            notNull: true,
            default: lit('unavailable'),
            codecRef: { codecId: 'pg/text@1' },
          }),
          col('recommendation', 'text', { codecRef: { codecId: 'pg/text@1' } }),
          col('selected', 'bool', {
            notNull: true,
            default: lit(false),
            codecRef: { codecId: 'pg/bool@1' },
          }),
          col('slotId', 'text', { notNull: true, codecRef: { codecId: 'pg/text@1' } }),
          col('stopLoss', 'float8', { codecRef: { codecId: 'pg/float8@1' } }),
          col('symbol', 'text', { notNull: true, codecRef: { codecId: 'pg/text@1' } }),
          col('targetPrice', 'float8', { codecRef: { codecId: 'pg/float8@1' } }),
        ],
        constraints: [primaryKey(['id'])],
      }),
      this.createTable({
        schema: 'public',
        table: 'market_scan_slots',
        columns: [
          col('createdAt', 'timestamp(3)', {
            notNull: true,
            default: fn(sql`now()`),
            codecRef: { codecId: 'pg/timestamp-date@1', typeParams: { precision: 3 } },
          }),
          col('durationMs', 'int4', { codecRef: { codecId: 'pg/int4@1' } }),
          col('error', 'text', { codecRef: { codecId: 'pg/text@1' } }),
          col('id', 'text', { notNull: true, codecRef: { codecId: 'pg/text@1' } }),
          col('readyCount', 'int4', {
            notNull: true,
            default: lit(0),
            codecRef: { codecId: 'pg/int4@1' },
          }),
          col('reducedCount', 'int4', {
            notNull: true,
            default: lit(0),
            codecRef: { codecId: 'pg/int4@1' },
          }),
          col('slot', 'text', { notNull: true, codecRef: { codecId: 'pg/text@1' } }),
          col('status', 'text', {
            notNull: true,
            default: lit('running'),
            codecRef: { codecId: 'pg/text@1' },
          }),
          col('totalCount', 'int4', {
            notNull: true,
            default: lit(0),
            codecRef: { codecId: 'pg/int4@1' },
          }),
          col('tradingDate', 'text', { notNull: true, codecRef: { codecId: 'pg/text@1' } }),
          col('unavailableCount', 'int4', {
            notNull: true,
            default: lit(0),
            codecRef: { codecId: 'pg/int4@1' },
          }),
          col('updatedAt', 'timestamp(3)', {
            notNull: true,
            codecRef: { codecId: 'pg/timestamp-date@1', typeParams: { precision: 3 } },
          }),
        ],
        constraints: [primaryKey(['id'])],
      }),
      this.createIndex({
        schema: 'public',
        table: 'market_scan_items',
        index: 'market_scan_items_category_idx',
        columns: ['category'],
      }),
      this.createIndex({
        schema: 'public',
        table: 'market_scan_items',
        index: 'market_scan_items_slotId_idx',
        columns: ['slotId'],
      }),
      this.createIndex({
        schema: 'public',
        table: 'market_scan_items',
        index: 'market_scan_items_slotId_symbol_category_key',
        columns: ['slotId', 'symbol', 'category'],
        extras: { unique: true },
      }),
      this.createIndex({
        schema: 'public',
        table: 'market_scan_items',
        index: 'market_scan_items_symbol_idx',
        columns: ['symbol'],
      }),
      this.createIndex({
        schema: 'public',
        table: 'market_scan_slots',
        index: 'market_scan_slots_createdAt_idx',
        columns: ['createdAt'],
      }),
      this.createIndex({
        schema: 'public',
        table: 'market_scan_slots',
        index: 'market_scan_slots_tradingDate_slot_key',
        columns: ['tradingDate', 'slot'],
        extras: { unique: true },
      }),
      this.addForeignKey({
        schema: 'public',
        table: 'market_scan_items',
        foreignKey: {
          name: 'market_scan_items_slotId_fkey',
          columns: ['slotId'],
          references: { schema: 'public', table: 'market_scan_slots', columns: ['id'] },
          onDelete: 'cascade',
          onUpdate: 'cascade',
        },
      }),
    ];
  }
}

MigrationCLI.run(import.meta.url, M);
