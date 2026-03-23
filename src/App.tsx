import { useEffect, useMemo, useRef, useState } from 'react';
import type React from 'react';
import './App.css';
import { BASE_ITEMS, BASE_TO_CONDITIONS, CONDITIONS_LIST } from './data/cs2_items';

type ItemRecord = {
  id: number;
  market_hash_name: string;
  app_id: number;
  market_name: string;
  last_update: string | null;
  price_min: number | null;
  price_median: number | null;
  price_max: number | null;
  price_min_eur?: number | null;
  price_median_eur?: number | null;
  price_max_eur?: number | null;
  volume: number | null;
  notify_enabled?: number | null;
  notify_threshold?: number | null;
  last_notified_at?: string | null;
};

type HistoryPoint = {
  date: string;
  price: number;
  min?: number;
};

type NotificationRecord = {
  id: number;
  item_id: number;
  market_hash_name: string;
  change_percent: number;
  old_price: number;
  new_price: number;
  created_at: string;
  seen: number;
};

function formatNumber(value: number | null) {
  if (value === null || Number.isNaN(value)) return '—';
  return value.toLocaleString('en-US', { maximumFractionDigits: 2 });
}

function formatDate(value: string | null) {
  if (!value) return '—';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '—';
  return date.toLocaleString();
}

function App() {
  const [items, setItems] = useState<ItemRecord[]>([]);
  const [selectedId, setSelectedId] = useState<number | null>(null);
  const [marketName, setMarketName] = useState('');
  const [condition, setCondition] = useState<string>('');
  const [isStatTrak, setIsStatTrak] = useState(false);
  const [showSuggestions, setShowSuggestions] = useState(false);
  const [showEur, setShowEur] = useState(false);
  const [showMenu, setShowMenu] = useState(false);
  const [showNotifications, setShowNotifications] = useState(false);
  const [notifications, setNotifications] = useState<NotificationRecord[]>([]);
  const [globalNotifyThreshold, setGlobalNotifyThreshold] = useState(20);
  const [globalNotifyEnabled, setGlobalNotifyEnabled] = useState(true);
  const [globalNotifyCooldown, setGlobalNotifyCooldown] = useState(6);
  const [status, setStatus] = useState('');
  const [loading, setLoading] = useState(false);
  const [history, setHistory] = useState<HistoryPoint[]>([]);
  const [failedItems, setFailedItems] = useState<
    { id: number; market_hash_name: string; reason: string }[]
  >([]);
  const [lastRefresh, setLastRefresh] = useState<string | null>(null);
  const [lastFailureAt, setLastFailureAt] = useState<string | null>(null);
  const [tooltip, setTooltip] = useState<{
    visible: boolean;
    x: number;
    y: number;
    ts: string;
    price: number;
    priceEur?: number;
  }>({ visible: false, x: 0, y: 0, ts: '', price: 0 });
  const chartRef = useRef<HTMLDivElement>(null);
  const tooltipRef = useRef<HTMLDivElement>(null);

  const selected = useMemo(
    () => items.find((item) => item.id === selectedId) || null,
    [items, selectedId]
  );

  useEffect(() => {
    if (!window.api) {
      setStatus('Desktop bridge not available. Run with Electron.');
      return;
    }
    window.api
      .listItems()
      .then((data) => {
        setItems(data);
        if (data.length > 0) setSelectedId(data[0].id);
      })
      .catch((err) => {
        setStatus(String(err));
      });
    window.api
      .getMeta('last_refresh')
      .then((value) => setLastRefresh(value))
      .catch(() => {});

    window.api
      .getSettings()
      .then((settings) => {
        setGlobalNotifyThreshold(settings.notify_threshold);
        setGlobalNotifyEnabled(settings.notify_enabled);
        setGlobalNotifyCooldown(settings.notify_cooldown_hours);
      })
      .catch(() => {});

    window.api
      .getNotifications()
      .then((list) => setNotifications(list))
      .catch(() => {});

    const metaTimer = setInterval(() => {
      window.api
        .getMeta('last_refresh')
        .then((value) => setLastRefresh(value))
        .catch(() => {});
      window.api
        .getMeta('last_refresh_failed_at')
        .then((value) => {
          if (!value || value === lastFailureAt) return;
          setLastFailureAt(value);
          return window.api.getMeta('last_refresh_failed');
        })
        .then((payload) => {
          if (!payload) return;
          try {
            const parsed = JSON.parse(payload);
            if (Array.isArray(parsed) && parsed.length > 0) {
              setFailedItems(parsed);
              setStatus('Some items failed to refresh in background.');
            }
          } catch (_err) {
            // ignore invalid payload
          }
        })
        .catch(() => {});
    }, 60_000);

    return () => clearInterval(metaTimer);
  }, []);

  useEffect(() => {
    if (!window.api || selectedId === null) return;
    window.api
      .getHistory(selectedId, 60)
      .then((data) => setHistory(data))
      .catch((err) => setStatus(String(err)));
  }, [selectedId]);

  useEffect(() => {
    if (!window.api || !showNotifications) return;
    window.api
      .getNotifications()
      .then((list) => setNotifications(list))
      .catch(() => {});
  }, [showNotifications]);

  async function handleAdd() {
    if (!window.api) return;
    const base = normalizeBase(marketName);
    const name = buildMarketHashName(base, isStatTrak, condition);
    if (!name) return;

    setLoading(true);
    setStatus('Adding item...');
    try {
      const item = await window.api.addItem(name);
      setItems((prev) => {
        const exists = prev.find((p) => p.id === item.id);
        if (exists) return prev;
        return [item, ...prev];
      });
      setSelectedId(item.id);
      setMarketName('');
      setStatus('Item added. Click refresh to fetch price.');
    } catch (err) {
      setStatus(String(err));
    } finally {
      setLoading(false);
    }
  }

  async function handleRefresh(itemId: number) {
    if (!window.api) return;
    setLoading(true);
    setStatus('Refreshing price...');
    try {
      const updated = await window.api.refreshItem(itemId);
      setItems((prev) => prev.map((p) => (p.id === updated.id ? updated : p)));
      const updatedHistory = await window.api.getHistory(updated.id, 60);
      setHistory(updatedHistory);
      const list = await window.api.getNotifications();
      setNotifications(list);
      setStatus('Price updated.');
    } catch (err) {
      setStatus(String(err));
    } finally {
      setLoading(false);
    }
  }

  async function handleRefreshAll() {
    if (!window.api) return;
    if (items.length === 0) return;
    setLoading(true);
    setStatus('Refreshing all items...');
    try {
      const result = await window.api.refreshAll();
      if (result.updated.length > 0) {
        const updatedMap = new Map(result.updated.map((item) => [item.id, item]));
        setItems((prev) => prev.map((item) => updatedMap.get(item.id) ?? item));
        if (selectedId !== null) {
          const updatedHistory = await window.api.getHistory(selectedId, 60);
          setHistory(updatedHistory);
        }
      }
      if (result.failed.length > 0) {
        setFailedItems(result.failed);
        setStatus('Some items failed to refresh.');
      } else {
        setStatus('All items refreshed.');
      }
      const latest = await window.api.getMeta('last_refresh');
      setLastRefresh(latest);
      const list = await window.api.getNotifications();
      setNotifications(list);
    } catch (err) {
      setStatus(String(err));
    } finally {
      setLoading(false);
    }
  }

  async function handleDelete(itemId: number) {
    if (!window.api) return;
    setLoading(true);
    setStatus('Deleting item...');
    try {
      await window.api.deleteItem(itemId);
      setItems((prev) => prev.filter((p) => p.id !== itemId));
      setHistory((prev) => (selectedId === itemId ? [] : prev));
      if (selectedId === itemId) {
        setSelectedId(null);
      }
      setStatus('Item deleted.');
    } catch (err) {
      setStatus(String(err));
    } finally {
      setLoading(false);
    }
  }

  async function handleMarkNotificationsSeen() {
    if (!window.api) return;
    await window.api.markNotificationsSeen();
    const list = await window.api.getNotifications();
    setNotifications(list);
  }

  async function handleSaveGlobalSettings(next?: {
    notify_threshold?: number;
    notify_enabled?: boolean;
    notify_cooldown_hours?: number;
  }) {
    if (!window.api) return;
    await window.api.setSettings({
      notify_threshold: next?.notify_threshold ?? globalNotifyThreshold,
      notify_enabled: next?.notify_enabled ?? globalNotifyEnabled,
      notify_cooldown_hours: next?.notify_cooldown_hours ?? globalNotifyCooldown,
    });
  }

  async function handleUpdateItemNotify(
    itemId: number,
    notifyEnabled: boolean,
    notifyThreshold: number | null
  ) {
    if (!window.api) return;
    const updated = await window.api.updateItemNotify(itemId, {
      notify_enabled: notifyEnabled,
      notify_threshold: notifyThreshold,
    });
    setItems((prev) => prev.map((p) => (p.id === updated.id ? updated : p)));
  }

  const chart = history.length > 0 ? buildChart(history) : null;
  const unreadCount = notifications.filter((n) => n.seen === 0).length;
  const eurRatio =
    selected && selected.price_median && selected.price_median_eur
      ? selected.price_median_eur / selected.price_median
      : null;

  const suggestions = useMemo(() => {
    let list = BASE_ITEMS;
    if (condition) {
      list = list.filter((item) => BASE_TO_CONDITIONS[item]?.includes(condition));
    }
    const query = marketName.trim().toLowerCase();
    if (!query) return list.slice(0, 30);
    return list.filter((item) => item.toLowerCase().includes(query)).slice(0, 30);
  }, [condition, marketName]);

  return (
    <div className="app-shell">
      <header className="topbar">
        <div>
          <h1>CS2 Market Tracker</h1>
          <p className="subtitle">Steam-only price tracking with local storage</p>
        </div>
        <div className="topbar-actions">
          <button onClick={handleRefreshAll} disabled={loading || items.length === 0}>
            Refresh all
          </button>
          <button
            className="menu-button"
            onClick={() => {
              setShowNotifications((v) => !v);
              setShowMenu(false);
            }}
            aria-label="Notifications"
            title="Notifications"
          >
            🔔
            <span className="menu-label">Notifications</span>
            {unreadCount > 0 && <span className="badge">{unreadCount}</span>}
          </button>
          <button
            className="menu-button"
            onClick={() => {
              setShowMenu((v) => !v);
              setShowNotifications(false);
            }}
          >
            ☰
          </button>
          <div className="topbar-meta">
            <div className="status">{status}</div>
            <div className="last-refresh">
              Last background refresh: {formatDate(lastRefresh)}
            </div>
          </div>
        </div>
      </header>

      {showNotifications && (
        <aside className="menu-panel notifications-panel">
          <h3>Notifications</h3>
          <div className="notification-actions">
            <button onClick={handleMarkNotificationsSeen}>Mark all seen</button>
          </div>
          {notifications.length === 0 ? (
            <p className="empty">No notifications yet.</p>
          ) : (
            <ul className="notifications-list">
              {notifications.map((note) => (
                <li key={note.id} className={note.seen ? '' : 'unseen'}>
                  <div className="note-title">{note.market_hash_name}</div>
                  <div className="note-meta">
                    {note.change_percent.toFixed(2)}% • $
                    {note.old_price.toFixed(2)} → ${note.new_price.toFixed(2)}
                  </div>
                  <div className="note-time">{formatDate(note.created_at)}</div>
                </li>
              ))}
            </ul>
          )}
        </aside>
      )}

      {showMenu && (
        <aside className="menu-panel">
          <h3>Display</h3>
          <label className="checkbox">
            <input
              type="checkbox"
              checked={showEur}
              onChange={(event) => setShowEur(event.target.checked)}
            />
            Show EUR
          </label>
          <h3 className="panel-subhead">Alerts</h3>
          <label className="checkbox">
            <input
              type="checkbox"
              checked={globalNotifyEnabled}
              onChange={(event) => {
                const next = event.target.checked;
                setGlobalNotifyEnabled(next);
                handleSaveGlobalSettings({ notify_enabled: next });
              }}
            />
            Enable notifications
          </label>
          <label className="input-row">
            Global threshold (%)
            <input
              type="number"
              min="0"
              step="0.1"
              value={globalNotifyThreshold}
              onChange={(event) => setGlobalNotifyThreshold(Number(event.target.value))}
              onBlur={(event) =>
                handleSaveGlobalSettings({
                  notify_threshold: Number(event.target.value),
                })
              }
            />
          </label>
          <label className="input-row">
            Cooldown (hours)
            <input
              type="number"
              min="0"
              step="1"
              value={globalNotifyCooldown}
              onChange={(event) => setGlobalNotifyCooldown(Number(event.target.value))}
              onBlur={(event) =>
                handleSaveGlobalSettings({
                  notify_cooldown_hours: Number(event.target.value),
                })
              }
            />
          </label>
        </aside>
      )}

      <main className="layout">
        <section className="sidebar">
          <div className="add-item">
            <label htmlFor="market-name">Add item</label>
            <input
              id="market-name"
              value={marketName}
              onChange={(event) => setMarketName(event.target.value)}
              onFocus={() => setShowSuggestions(true)}
              onBlur={() => setTimeout(() => setShowSuggestions(false), 120)}
              placeholder="AK-47 | Redline"
            />
            {showSuggestions && suggestions.length > 0 && (
              <div className="suggestions">
                {suggestions.map((item) => (
                  <button
                    key={item}
                    className="suggestion-item"
                    onMouseDown={() => {
                      setMarketName(item);
                      setShowSuggestions(false);
                    }}
                  >
                    {item}
                  </button>
                ))}
              </div>
            )}
            <div className="selectors">
              <label className="checkbox">
                <input
                  type="checkbox"
                  checked={isStatTrak}
                  onChange={(event) => setIsStatTrak(event.target.checked)}
                />
                StatTrak™
              </label>
              <select
                value={condition}
                onChange={(event) => setCondition(event.target.value)}
                className={`condition-select ${conditionClass(condition)}`}
              >
                <option value="">No condition</option>
                {CONDITIONS_LIST.map((entry) => (
                  <option key={entry} value={entry}>
                    {entry}
                  </option>
                ))}
              </select>
            </div>
            <button onClick={handleAdd} disabled={loading || !marketName.trim()}>
              Add to watchlist
            </button>
            <p className="hint">Start typing to see suggestions.</p>
          </div>

          <div className="list">
            {items.length === 0 ? (
              <p className="empty">No items yet. Add one above.</p>
            ) : (
              items.map((item) => (
                <div
                  key={item.id}
                  className={item.id === selectedId ? 'list-item active' : 'list-item'}
                >
                  <button className="list-select" onClick={() => setSelectedId(item.id)}>
                    <span>{item.market_name}</span>
                    <span className="price">
                      {formatUsdWithEur(
                        item.price_median,
                        item.price_median_eur,
                        showEur
                      )}
                    </span>
                  </button>
                  <button
                    className="list-delete"
                    onClick={() => handleDelete(item.id)}
                    disabled={loading}
                    aria-label={`Delete ${item.market_name}`}
                    title="Delete item"
                  >
                    ✕
                  </button>
                </div>
              ))
            )}
          </div>
        </section>

        <section className="content">
          {selected ? (
            <div className="card">
              <div className="card-header">
                <div>
                  <h2>{selected.market_name}</h2>
                  <p>App ID: {selected.app_id}</p>
                </div>
                <button onClick={() => handleRefresh(selected.id)} disabled={loading}>
                  Refresh price
                </button>
              </div>

              <div className="stats">
                <div>
                  <span>Lowest</span>
                  <strong>
                    {formatUsdWithEur(
                      selected.price_min,
                      selected.price_min_eur,
                      showEur
                    )}
                  </strong>
                </div>
                <div>
                  <span>Median</span>
                  <strong>
                    {formatUsdWithEur(
                      selected.price_median,
                      selected.price_median_eur,
                      showEur
                    )}
                  </strong>
                </div>
                <div>
                  <span>Highest</span>
                  <strong>
                    {formatUsdWithEur(
                      selected.price_max,
                      selected.price_max_eur,
                      showEur
                    )}
                  </strong>
                </div>
                <div>
                  <span>Volume</span>
                  <strong>{formatNumber(selected.volume)}</strong>
                </div>
              </div>

              <div className="meta">
                <p>Last update: {formatDate(selected.last_update)}</p>
                <p className="disclaimer">
                  Not investment advice. Data is informational and may be delayed.
                </p>
              </div>

              <div className="alerts">
                <h3>Alerts</h3>
                <label className="checkbox">
                  <input
                    type="checkbox"
                    checked={selected.notify_enabled !== 0}
                    onChange={(event) =>
                      handleUpdateItemNotify(
                        selected.id,
                        event.target.checked,
                        selected.notify_threshold ?? null
                      )
                    }
                  />
                  Enable alerts for this item
                </label>
                <label className="input-row">
                  Item threshold (%)
                  <input
                    type="number"
                    min="0"
                    step="0.1"
                    placeholder={`Use global (${globalNotifyThreshold}%)`}
                    value={selected.notify_threshold ?? ''}
                    onChange={(event) =>
                      handleUpdateItemNotify(
                        selected.id,
                        selected.notify_enabled !== 0,
                        event.target.value === '' ? null : Number(event.target.value)
                      )
                    }
                  />
                </label>
              </div>

              <div className="chart">
                <h3>Recent price points</h3>
                {chart ? (
                  <div className="chart-canvas" ref={chartRef}>
                    <svg viewBox="0 0 600 200" role="img" aria-label="Price history">
                      <path
                        d={chart.line}
                        fill="none"
                        stroke="var(--chart-line)"
                        strokeWidth="3"
                      />
                      <path d={chart.area} fill="var(--chart-area)" />
                      <path
                        d={chart.minLine}
                        fill="none"
                        stroke="var(--chart-min)"
                        strokeWidth="2"
                        strokeOpacity="0.6"
                      />
                      {chart.pointsWithTs.map((point, index) => (
                        <circle
                          key={index}
                          cx={point.x}
                          cy={point.y}
                          r="4"
                          fill="var(--text)"
                          onMouseEnter={(event) => {
                            updateTooltip(event, point, eurRatio, chartRef, tooltipRef, setTooltip);
                          }}
                          onMouseMove={(event) => {
                            updateTooltip(event, point, eurRatio, chartRef, tooltipRef, setTooltip);
                          }}
                          onMouseLeave={() =>
                            setTooltip((prev) => ({ ...prev, visible: false }))
                          }
                        />
                      ))}
                    </svg>
                    {tooltip.visible && (
                      <div
                        className="chart-tooltip"
                        ref={tooltipRef}
                        style={{ left: tooltip.x, top: tooltip.y }}
                      >
                        <div>{new Date(tooltip.ts).toLocaleString()}</div>
                        <strong>
                          {formatUsdWithEur(
                            tooltip.price,
                            tooltip.priceEur ?? null,
                            showEur
                          )}
                        </strong>
                      </div>
                    )}
                  </div>
                ) : (
                  <p className="empty">No history yet. Refresh to start collecting.</p>
                )}
                {chart && (
                  <div className="chart-meta">
                    <span>${formatNumber(chart.min)}</span>
                    <span>${formatNumber(chart.max)}</span>
                  </div>
                )}
              </div>
            </div>
          ) : (
            <div className="card empty-card">Select an item to view details.</div>
          )}
        </section>
      </main>

      {failedItems.length > 0 && (
        <div className="modal-backdrop" role="presentation">
          <div className="modal" role="dialog" aria-modal="true">
            <h3>Some items failed to refresh</h3>
            <ul>
              {failedItems.map((item) => (
                <li key={item.id}>
                  <strong>{item.market_hash_name}</strong>
                  <span>{item.reason}</span>
                </li>
              ))}
            </ul>
            <button onClick={() => setFailedItems([])}>Close</button>
          </div>
        </div>
      )}
    </div>
  );
}

export default App;

function updateTooltip(
  event: React.MouseEvent<SVGCircleElement, MouseEvent>,
  point: { ts: string; price: number },
  eurRatio: number | null,
  chartRef: React.RefObject<HTMLDivElement>,
  tooltipRef: React.RefObject<HTMLDivElement>,
  setTooltip: React.Dispatch<
    React.SetStateAction<{
      visible: boolean;
      x: number;
      y: number;
      ts: string;
      price: number;
      priceEur?: number;
    }>
  >
) {
  const rect = chartRef.current?.getBoundingClientRect();
  if (!rect) return;
  const tooltipWidth = tooltipRef.current?.offsetWidth ?? 160;
  const tooltipHeight = tooltipRef.current?.offsetHeight ?? 48;

  let x = event.clientX - rect.left + 12;
  let y = event.clientY - rect.top + 12;

  const maxX = rect.width - tooltipWidth - 8;
  const maxY = rect.height - tooltipHeight - 8;

  if (x > maxX) x = Math.max(8, event.clientX - rect.left - tooltipWidth - 12);
  if (y > maxY) y = Math.max(8, event.clientY - rect.top - tooltipHeight - 12);

  setTooltip({
    visible: true,
    x,
    y,
    ts: point.ts,
    price: point.price,
    priceEur: eurRatio ? point.price * eurRatio : undefined,
  });
}

function formatUsdWithEur(
  usd: number | null | undefined,
  eur: number | null | undefined,
  showEur: boolean
) {
  const usdText = `$${formatNumber(usd ?? null)}`;
  if (!showEur || eur === null || eur === undefined) return usdText;
  return (
    <>
      {usdText} <span className="eur">€{formatNumber(eur)}</span>
    </>
  );
}

const CONDITION_LABELS = new Set(CONDITIONS_LIST);

function normalizeBase(name: string) {
  let base = name.trim();
  if (base.startsWith('StatTrak™ ')) {
    base = base.slice('StatTrak™ '.length);
  }
  const match = base.match(/\(([^)]+)\)$/);
  if (match && CONDITION_LABELS.has(match[1])) {
    base = base.slice(0, base.length - match[0].length).trim();
  }
  return base;
}

function buildMarketHashName(base: string, statTrak: boolean, condition: string) {
  if (!base) return '';
  let name = base;
  if (condition) {
    name = `${name} (${condition})`;
  }
  if (statTrak) {
    name = `StatTrak™ ${name}`;
  }
  return name;
}

function conditionClass(value: string) {
  switch (value) {
    case 'Factory New':
      return 'condition-fn';
    case 'Minimal Wear':
      return 'condition-mw';
    case 'Field-Tested':
      return 'condition-ft';
    case 'Well-Worn':
      return 'condition-ww';
    case 'Battle-Scarred':
      return 'condition-bs';
    default:
      return 'condition-none';
  }
}

function buildChart(points: HistoryPoint[]) {
  const values = points.map((p) => p.price).filter((p) => Number.isFinite(p));
  const minValues = points
    .map((p) => (Number.isFinite(p.min) ? (p.min as number) : p.price))
    .filter((p) => Number.isFinite(p));
  if (values.length < 2) return null;

  const min = Math.min(...values, ...minValues);
  const max = Math.max(...values, ...minValues);
  const padding = 20;
  const width = 600;
  const height = 200;
  const xStep = (width - padding * 2) / (values.length - 1);
  const scale = max === min ? 1 : (height - padding * 2) / (max - min);

  const coords = values.map((value, index) => {
    const x = padding + index * xStep;
    const y = height - padding - (value - min) * scale;
    return { x, y };
  });

  const minCoords = minValues.map((value, index) => {
    const x = padding + index * xStep;
    const y = height - padding - (value - min) * scale;
    return { x, y };
  });

  const line = coords
    .map((point, index) => `${index === 0 ? 'M' : 'L'}${point.x},${point.y}`)
    .join(' ');
  const area = `${line} L ${coords[coords.length - 1].x},${height - padding} L ${coords[0].x},${height - padding} Z`;

  const minLine = minCoords
    .map((point, index) => `${index === 0 ? 'M' : 'L'}${point.x},${point.y}`)
    .join(' ');

  const pointsWithTs = points.map((p, index) => ({
    x: padding + index * xStep,
    y: height - padding - (p.price - min) * scale,
    ts: p.date,
    price: p.price,
  }));

  return { line, area, minLine, min, max, pointsWithTs };
}
