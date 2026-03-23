# CS2 Tracker

A desktop CS2 Steam Market tracker with a local SQLite database, watchlist, price history chart, alerts, and background refresh.

## Features
- Add CS2 items to a watchlist (StatTrak + condition support)
- Refresh prices and store price history locally
- Tooltip chart with recent points and lowest price overlay
- Notifications when price moves beyond a threshold in 24h
- Background refresh scheduler (LaunchAgent on macOS)
- Optional EUR display alongside USD

## Tech Stack
- Electron (main process + preload)
- Vite + React (renderer)
- SQLite via better-sqlite3

## Getting Started

### Install
```bash
npm install
```

### Run (dev)
```bash
npm run dev
```

### Build (optional)
```bash
npm run build
```

## Background Refresh (macOS)
The project includes a LaunchAgent script to refresh the database every 12 hours.
If you want it enabled, use the provided `tools/daemon/refresh_watchlist.cjs` with a LaunchAgent plist.

## Project Structure
- `electron/` main process + preload
- `src/` renderer UI
- `tools/daemon/` background refresh script

## License
MIT
