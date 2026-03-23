const { app, BrowserWindow, ipcMain, Notification } = require('electron');
const path = require('path');
const fs = require('fs');
const Database = require('better-sqlite3');

const isDev = !!process.env.VITE_DEV_SERVER_URL;

function getDbPath() {
  const userData = app.getPath('userData');
  const dbPath = path.join(userData, 'cs2_market_tracker.db');
  return dbPath;
}

function ensureDb(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS items (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      market_hash_name TEXT UNIQUE NOT NULL,
      app_id INTEGER NOT NULL DEFAULT 730,
      market_name TEXT NOT NULL,
      last_update TEXT,
      price_min REAL,
      price_median REAL,
      price_max REAL,
      volume INTEGER
    );

    CREATE TABLE IF NOT EXISTS price_history_points (
      item_id INTEGER NOT NULL,
      ts TEXT NOT NULL,
      price REAL NOT NULL,
      min_price REAL,
      PRIMARY KEY (item_id, ts)
    );

    CREATE TABLE IF NOT EXISTS meta (
      key TEXT PRIMARY KEY,
      value TEXT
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

    CREATE INDEX IF NOT EXISTS idx_notifications_created_at
      ON notifications(created_at);
  `);
}

function ensureHistoryPointsSchema(db) {
  const columns = db.prepare('PRAGMA table_info(price_history_points)').all();
  const hasMin = columns.some((col) => col.name === 'min_price');
  if (!hasMin) {
    db.exec('ALTER TABLE price_history_points ADD COLUMN min_price REAL');
  }
}

function migrateHistory(db) {
  const oldExists = db
    .prepare(
      "SELECT name FROM sqlite_master WHERE type='table' AND name='price_history'"
    )
    .get();
  if (!oldExists) return;

  const hasPoints = db
    .prepare('SELECT 1 FROM price_history_points LIMIT 1')
    .get();
  if (hasPoints) return;

  const rows = db.prepare('SELECT item_id, date, price FROM price_history').all();
  const insert = db.prepare(
    'INSERT OR REPLACE INTO price_history_points (item_id, ts, price, min_price) VALUES (?, ?, ?, ?)'
  );

  for (const row of rows) {
    const ts = `${row.date}T12:00:00.000Z`;
    insert.run(row.item_id, ts, row.price, row.price);
  }
}

let db;
let autoRefreshTimer = null;
let openRefreshTimer = null;
let refreshQueue = Promise.resolve();
let refreshBusy = false;

function runRefreshQueued(task, { skipIfBusy = false } = {}) {
  if (skipIfBusy && refreshBusy) return;
  const run = async () => {
    refreshBusy = true;
    try {
      return await task();
    } finally {
      refreshBusy = false;
    }
  };
  const next = refreshQueue.then(run);
  refreshQueue = next.catch(() => {});
  return next;
}

function openDb() {
  if (!db) {
    const dbPath = getDbPath();
    fs.mkdirSync(path.dirname(dbPath), { recursive: true });
    db = new Database(dbPath);
    ensureDb(db);
    ensureHistoryPointsSchema(db);
    migrateHistory(db);
    ensureItemsSchema(db);
    ensureMetaDefaults(db);
  }
  return db;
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

async function maybeNotify(db, item, currentPrice, nowIso) {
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

  showDesktopNotification(item, change, past.price, currentPrice);
}

function formatUsdValue(value) {
  if (value === null || value === undefined || Number.isNaN(value)) return '—';
  return `$${Number(value).toFixed(2)}`;
}

function showDesktopNotification(item, change, oldPrice, newPrice) {
  if (!Notification.isSupported()) return;
  const direction = change >= 0 ? 'up' : 'down';
  const title = 'CS2 Market Alert';
  const body = `${item.market_hash_name} ${direction} ${Math.abs(change).toFixed(1)}% (${formatUsdValue(oldPrice)} → ${formatUsdValue(newPrice)})`;
  const notification = new Notification({ title, body, silent: false });
  notification.show();
}

async function refreshAllInternal({ onlyIfStaleMs = 0 } = {}) {
  const db = openDb();
  const items = db.prepare('SELECT * FROM items ORDER BY id DESC').all();
  const updated = [];
  const failed = [];

  for (const item of items) {
    if (isExcludedName(item.market_hash_name)) continue;
    if (onlyIfStaleMs && !shouldRefresh(item.last_update, onlyIfStaleMs)) continue;

    try {
      const price = await fetchPriceOverview(item.market_hash_name, 1);
      let priceEur = null;
      try {
        priceEur = await fetchPriceOverview(item.market_hash_name, 3);
      } catch (err) {
        console.warn('EUR fetch failed', item.market_hash_name);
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

      await maybeNotify(db, item, price.median, now);

      updated.push(db.prepare('SELECT * FROM items WHERE id = ?').get(item.id));
    } catch (err) {
      console.error('Refresh failed', item.market_hash_name, err);
      failed.push({
        id: item.id,
        market_hash_name: item.market_hash_name,
        reason: err?.message ? String(err.message) : 'Unknown error',
      });
    }

    // Small delay to reduce rate-limit risk.
    await new Promise((resolve) => setTimeout(resolve, 500));
  }

  const now = new Date().toISOString();
  db.prepare('INSERT OR REPLACE INTO meta (key, value) VALUES (?, ?)').run(
    'last_refresh',
    now
  );
  if (failed.length > 0) {
    db.prepare('INSERT OR REPLACE INTO meta (key, value) VALUES (?, ?)').run(
      'last_refresh_failed',
      JSON.stringify(failed.slice(0, 50))
    );
    db.prepare('INSERT OR REPLACE INTO meta (key, value) VALUES (?, ?)').run(
      'last_refresh_failed_at',
      now
    );
  } else {
    db.prepare('INSERT OR REPLACE INTO meta (key, value) VALUES (?, ?)').run(
      'last_refresh_failed',
      ''
    );
  }

  return { updated, failed };
}

function createWindow() {
  const mainWindow = new BrowserWindow({
    width: 1200,
    height: 800,
    backgroundColor: '#0f1115',
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
    },
  });

  mainWindow.on('ready-to-show', () => {
    mainWindow.show();
  });

  mainWindow.webContents.on('did-fail-load', (_event, code, desc, url) => {
    console.error('Failed to load', { code, desc, url });
  });

  if (isDev) {
    mainWindow.loadURL(process.env.VITE_DEV_SERVER_URL);
    mainWindow.webContents.openDevTools();
  } else {
    mainWindow.loadFile(path.join(__dirname, '../dist/index.html'));
  }
}

app.whenReady().then(() => {
  openDb();
  createWindow();

  const twelveHoursMs = 12 * 60 * 60 * 1000;
  const tenMinutesMs = 10 * 60 * 1000;

  setTimeout(async () => {
    await runRefreshQueued(
      () => refreshAllInternal({ onlyIfStaleMs: tenMinutesMs }),
      { skipIfBusy: true }
    );
  }, 10_000);
  autoRefreshTimer = setInterval(async () => {
    await runRefreshQueued(
      () => refreshAllInternal({ onlyIfStaleMs: twelveHoursMs }),
      { skipIfBusy: true }
    );
  }, twelveHoursMs);

  openRefreshTimer = setInterval(async () => {
    if (BrowserWindow.getAllWindows().length === 0) return;
    await runRefreshQueued(
      () => refreshAllInternal({ onlyIfStaleMs: tenMinutesMs }),
      { skipIfBusy: true }
    );
  }, tenMinutesMs);

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      createWindow();
    }
  });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') {
    app.quit();
  }
});

ipcMain.handle('items:list', () => {
  const db = openDb();
  return db.prepare('SELECT * FROM items ORDER BY id DESC').all();
});

ipcMain.handle('items:add', (_event, marketHashName) => {
  const db = openDb();
  const name = String(marketHashName || '').trim();
  if (!name) throw new Error('Market name required');

  const insert = db.prepare(
    'INSERT OR IGNORE INTO items (market_hash_name, market_name) VALUES (?, ?)'
  );
  insert.run(name, name);

  return db.prepare('SELECT * FROM items WHERE market_hash_name = ?').get(name);
});

ipcMain.handle('items:delete', (_event, itemId) => {
  const db = openDb();
  const item = db.prepare('SELECT * FROM items WHERE id = ?').get(itemId);
  if (!item) return { ok: true };

  db.prepare('DELETE FROM price_history_points WHERE item_id = ?').run(itemId);
  db.prepare('DELETE FROM notifications WHERE item_id = ?').run(itemId);
  db.prepare('DELETE FROM items WHERE id = ?').run(itemId);

  return { ok: true };
});

ipcMain.handle('items:refresh', async (_event, itemId) => {
  return runRefreshQueued(async () => {
    const db = openDb();
    const item = db.prepare('SELECT * FROM items WHERE id = ?').get(itemId);
    if (!item) throw new Error('Item not found');

    const price = await fetchPriceOverview(item.market_hash_name, 1);
    let priceEur = null;
    try {
      priceEur = await fetchPriceOverview(item.market_hash_name, 3);
    } catch (err) {
      console.warn('EUR fetch failed', item.market_hash_name);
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

    await maybeNotify(db, item, price.median, now);

    return db.prepare('SELECT * FROM items WHERE id = ?').get(item.id);
  });
});

ipcMain.handle('items:refreshAll', async () => {
  return runRefreshQueued(() => refreshAllInternal());
});

ipcMain.handle('history:get', (_event, itemId, limit = 30) => {
  const db = openDb();
  const rows = db
    .prepare(
      'SELECT ts, price, min_price FROM price_history_points WHERE item_id = ? ORDER BY ts DESC LIMIT ?'
    )
    .all(itemId, limit);
  return rows.reverse().map((row) => ({
    date: row.ts,
    price: row.price,
    min: row.min_price ?? row.price,
  }));
});

ipcMain.handle('meta:get', (_event, key) => {
  const db = openDb();
  const row = db.prepare('SELECT value FROM meta WHERE key = ?').get(key);
  return row ? row.value : null;
});

ipcMain.handle('notify:get', () => {
  const db = openDb();
  return db
    .prepare('SELECT * FROM notifications ORDER BY created_at DESC LIMIT 200')
    .all();
});

ipcMain.handle('notify:markAllSeen', () => {
  const db = openDb();
  db.prepare('UPDATE notifications SET seen = 1 WHERE seen = 0').run();
  return { ok: true };
});

ipcMain.handle('settings:get', () => {
  const db = openDb();
  return {
    notify_threshold: getGlobalThreshold(db),
    notify_enabled: getGlobalNotifyEnabled(db),
    notify_cooldown_hours: getGlobalCooldownHours(db),
  };
});

ipcMain.handle('settings:set', (_event, payload) => {
  const db = openDb();
  if (typeof payload?.notify_threshold === 'number') {
    db.prepare('INSERT OR REPLACE INTO meta (key, value) VALUES (?, ?)').run(
      'notify_threshold',
      String(payload.notify_threshold)
    );
  }
  if (typeof payload?.notify_enabled === 'boolean') {
    db.prepare('INSERT OR REPLACE INTO meta (key, value) VALUES (?, ?)').run(
      'notify_enabled',
      payload.notify_enabled ? '1' : '0'
    );
  }
  if (typeof payload?.notify_cooldown_hours === 'number') {
    db.prepare('INSERT OR REPLACE INTO meta (key, value) VALUES (?, ?)').run(
      'notify_cooldown_hours',
      String(payload.notify_cooldown_hours)
    );
  }
  return { ok: true };
});

ipcMain.handle('items:notifyUpdate', (_event, itemId, settings) => {
  const db = openDb();
  const current = db
    .prepare('SELECT notify_enabled, notify_threshold FROM items WHERE id = ?')
    .get(itemId);
  const enabled =
    typeof settings?.notify_enabled === 'boolean'
      ? settings.notify_enabled
        ? 1
        : 0
      : current?.notify_enabled ?? 1;
  const threshold =
    settings?.notify_threshold === null || settings?.notify_threshold === undefined
      ? current?.notify_threshold ?? null
      : Number(settings.notify_threshold);
  db.prepare('UPDATE items SET notify_enabled = ?, notify_threshold = ? WHERE id = ?').run(
    enabled,
    threshold,
    itemId
  );
  return db.prepare('SELECT * FROM items WHERE id = ?').get(itemId);
});
