#!/usr/bin/env node

const path = require('path');
const os = require('os');
const fs = require('fs');
const Database = require('better-sqlite3');

const DEFAULT_DB = path.join(
  os.homedir(),
  'Library',
  'Application Support',
  'cs2markettracker',
  'cs2_market_tracker.db'
);

const argv = process.argv.slice(2);
const dbPathArgIndex = argv.indexOf('--db');
const dbPath = dbPathArgIndex >= 0 ? argv[dbPathArgIndex + 1] : DEFAULT_DB;

function log(msg) {
  console.log(`[refresh] ${msg}`);
}

function parsePrice(raw) {
  if (!raw || typeof raw !== 'string') return null;
  let cleaned = raw.replace(/\s/g, '').replace(/[^0-9.,]/g, '');
  if (!cleaned) return null;
  const hasComma = cleaned.includes(',');
  const hasDot = cleaned.includes('.');
  if (hasComma && !hasDot) {
    cleaned = cleaned.replace(/\./g, '').replace(',', '.');
  } else if (hasComma && hasDot) {
    if (cleaned.lastIndexOf(',') > cleaned.lastIndexOf('.')) {
      cleaned = cleaned.replace(/\./g, '').replace(',', '.');
    } else {
      cleaned = cleaned.replace(/,/g, '');
    }
  } else {
    cleaned = cleaned.replace(/,/g, '');
  }
  const value = Number.parseFloat(cleaned);
  return Number.isFinite(value) ? value : null;
}

async function fetchPriceOverview(marketHashName, currency = 1) {
  const params = new URLSearchParams({
    country: 'US',
    currency: String(currency),
    appid: '730',
    market_hash_name: marketHashName,
  });
  const url = `https://steamcommunity.com/market/priceoverview/?${params.toString()}`;

  const res = await fetch(url, { headers: { 'User-Agent': 'CS2MarketTracker/0.1' } });
  if (!res.ok) {
    throw new Error(`Steam response ${res.status}`);
  }
  const data = await res.json();
  if (!data || !data.success) {
    throw new Error('No price data returned');
  }

  return {
    min: parsePrice(data.lowest_price),
    median: parsePrice(data.median_price),
    max: parsePrice(data.highest_price),
    volume: data.volume ? Number.parseInt(String(data.volume).replace(/,/g, ''), 10) : null,
  };
}

function isExcludedName(name) {
  return /graffiti|patch/i.test(name);
}

function shouldRefresh(lastUpdate, maxAgeMs) {
  if (!lastUpdate) return true;
  const ts = Date.parse(lastUpdate);
  if (Number.isNaN(ts)) return true;
  return Date.now() - ts >= maxAgeMs;
}

function ensureMeta(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS meta (
      key TEXT PRIMARY KEY,
      value TEXT
    );
    CREATE TABLE IF NOT EXISTS price_history_points (
      item_id INTEGER NOT NULL,
      ts TEXT NOT NULL,
      price REAL NOT NULL,
      min_price REAL,
      PRIMARY KEY (item_id, ts)
    );
    CREATE TABLE IF NOT EXISTS notifications (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      item_id INTEGER NOT NULL,
      market_hash_name TEXT NOT NULL,
      change_percent REAL NOT NULL,
      old_price REAL NOT NULL,
      new_price REAL NOT NULL,
      created_at TEXT NOT NULL,
      seen INTEGER NOT NULL DEFAULT 0
    );
  `);
}

function ensureHistoryPointsSchema(db) {
  const columns = db.prepare('PRAGMA table_info(price_history_points)').all();
  const hasMin = columns.some((col) => col.name === 'min_price');
  if (!hasMin) {
    db.exec('ALTER TABLE price_history_points ADD COLUMN min_price REAL');
  }
}

function ensureItemsSchema(db) {
  const columns = db.prepare('PRAGMA table_info(items)').all();
  const columnNames = new Set(columns.map((col) => col.name));
  if (!columnNames.has('price_min_eur')) {
    db.exec('ALTER TABLE items ADD COLUMN price_min_eur REAL');
  }
  if (!columnNames.has('price_median_eur')) {
    db.exec('ALTER TABLE items ADD COLUMN price_median_eur REAL');
  }
  if (!columnNames.has('price_max_eur')) {
    db.exec('ALTER TABLE items ADD COLUMN price_max_eur REAL');
  }
  if (!columnNames.has('notify_enabled')) {
    db.exec('ALTER TABLE items ADD COLUMN notify_enabled INTEGER DEFAULT 1');
  }
  if (!columnNames.has('notify_threshold')) {
    db.exec('ALTER TABLE items ADD COLUMN notify_threshold REAL');
  }
  if (!columnNames.has('last_notified_at')) {
    db.exec('ALTER TABLE items ADD COLUMN last_notified_at TEXT');
  }
}

function ensureMetaDefaults(db) {
  const threshold = db.prepare('SELECT value FROM meta WHERE key = ?').get('notify_threshold');
  if (!threshold) {
    db.prepare('INSERT INTO meta (key, value) VALUES (?, ?)').run('notify_threshold', '20');
  }
  const enabled = db.prepare('SELECT value FROM meta WHERE key = ?').get('notify_enabled');
  if (!enabled) {
    db.prepare('INSERT INTO meta (key, value) VALUES (?, ?)').run('notify_enabled', '1');
  }
  const cooldown = db
    .prepare('SELECT value FROM meta WHERE key = ?')
    .get('notify_cooldown_hours');
  if (!cooldown) {
    db
      .prepare('INSERT INTO meta (key, value) VALUES (?, ?)')
      .run('notify_cooldown_hours', '6');
  }
}

function getGlobalThreshold(db) {
  const row = db.prepare('SELECT value FROM meta WHERE key = ?').get('notify_threshold');
  if (!row) return 20;
  const val = Number.parseFloat(row.value);
  return Number.isFinite(val) ? val : 20;
}

function getGlobalNotifyEnabled(db) {
  const row = db.prepare('SELECT value FROM meta WHERE key = ?').get('notify_enabled');
  if (!row) return true;
  return row.value === '1';
}

function getGlobalCooldownHours(db) {
  const row = db.prepare('SELECT value FROM meta WHERE key = ?').get('notify_cooldown_hours');
  if (!row) return 6;
  const val = Number.parseFloat(row.value);
  return Number.isFinite(val) ? val : 6;
}

function shouldNotifyCooldown(item, nowIso, cooldownHours) {
  if (!Number.isFinite(cooldownHours) || cooldownHours <= 0) return true;
  if (!item.last_notified_at) return true;
  const last = Date.parse(item.last_notified_at);
  if (Number.isNaN(last)) return true;
  const now = Date.parse(nowIso);
  return now - last >= cooldownHours * 60 * 60 * 1000;
}

function getPriceAt24h(db, itemId, nowIso) {
  const target = new Date(Date.parse(nowIso) - 24 * 60 * 60 * 1000).toISOString();
  return db
    .prepare(
      'SELECT price FROM price_history_points WHERE item_id = ? AND ts <= ? ORDER BY ts DESC LIMIT 1'
    )
    .get(itemId, target);
}

function maybeNotify(db, item, currentPrice, nowIso) {
  if (currentPrice === null || currentPrice === undefined) return;
  if (isExcludedName(item.market_hash_name)) return;
  if (!getGlobalNotifyEnabled(db)) return;
  if (item.notify_enabled === 0) return;

  const threshold =
    item.notify_threshold !== null && item.notify_threshold !== undefined
      ? Number(item.notify_threshold)
      : getGlobalThreshold(db);

  const past = getPriceAt24h(db, item.id, nowIso);
  if (!past || !past.price || past.price <= 0) return;

  const change = ((currentPrice - past.price) / past.price) * 100;
  if (Math.abs(change) < threshold) return;
  const cooldownHours = getGlobalCooldownHours(db);
  if (!shouldNotifyCooldown(item, nowIso, cooldownHours)) return;

  db.prepare(
    `INSERT INTO notifications (item_id, market_hash_name, change_percent, old_price, new_price, created_at, seen)
     VALUES (?, ?, ?, ?, ?, ?, 0)`
  ).run(item.id, item.market_hash_name, change, past.price, currentPrice, nowIso);

  db.prepare('UPDATE items SET last_notified_at = ? WHERE id = ?').run(nowIso, item.id);
}

async function main() {
  if (!fs.existsSync(dbPath)) {
    log(`DB not found at ${dbPath}. Nothing to refresh.`);
    return;
  }

  const db = new Database(dbPath);
  ensureMeta(db);
  ensureHistoryPointsSchema(db);
  ensureItemsSchema(db);
  ensureMetaDefaults(db);

  const items = db.prepare('SELECT * FROM items ORDER BY id DESC').all();
  const twelveHoursMs = 12 * 60 * 60 * 1000;

  log(`Refreshing ${items.length} items from DB...`);

  for (const item of items) {
    if (isExcludedName(item.market_hash_name)) continue;
    if (!shouldRefresh(item.last_update, twelveHoursMs)) continue;

    try {
      const price = await fetchPriceOverview(item.market_hash_name, 1);
      let priceEur = null;
      try {
        priceEur = await fetchPriceOverview(item.market_hash_name, 3);
      } catch (err) {
        log(`EUR fetch failed ${item.market_hash_name}`);
      }
      const now = new Date().toISOString();

      db.prepare(
        `UPDATE items
         SET last_update = ?, price_min = ?, price_median = ?, price_max = ?, volume = ?,
             price_min_eur = ?, price_median_eur = ?, price_max_eur = ?
         WHERE id = ?`
      ).run(
        now,
        price.min,
        price.median,
        price.max,
        price.volume,
        priceEur?.min ?? null,
        priceEur?.median ?? null,
        priceEur?.max ?? null,
        item.id
      );

      if (price.median !== null) {
        db.prepare(
          'INSERT OR REPLACE INTO price_history_points (item_id, ts, price, min_price) VALUES (?, ?, ?, ?)'
        ).run(item.id, now, price.median, price.min);
      }

      maybeNotify(db, item, price.median, now);

      log(`Updated ${item.market_hash_name}`);
    } catch (err) {
      log(`Failed ${item.market_hash_name}: ${err.message || err}`);
    }

    await new Promise((resolve) => setTimeout(resolve, 500));
  }

  const now = new Date().toISOString();
  db.prepare('INSERT OR REPLACE INTO meta (key, value) VALUES (?, ?)').run(
    'last_refresh',
    now
  );

  db.close();
  log('Refresh complete.');
}

main().catch((err) => {
  log(`Fatal error: ${err.message || err}`);
  process.exit(1);
});
