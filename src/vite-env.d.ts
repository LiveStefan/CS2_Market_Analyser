/// <reference types="vite/client" />

declare global {
  interface Window {
    api: {
      listItems: () => Promise<ItemRecord[]>;
      addItem: (marketHashName: string) => Promise<ItemRecord>;
      refreshItem: (itemId: number) => Promise<ItemRecord>;
      refreshAll: () => Promise<{
        updated: ItemRecord[];
        failed: { id: number; market_hash_name: string; reason: string }[];
      }>;
      deleteItem: (itemId: number) => Promise<{ ok: boolean }>;
      getHistory: (itemId: number, limit?: number) => Promise<HistoryPoint[]>;
      getMeta: (key: string) => Promise<string | null>;
      getNotifications: () => Promise<NotificationRecord[]>;
      markNotificationsSeen: () => Promise<{ ok: boolean }>;
      getSettings: () => Promise<{
        notify_threshold: number;
        notify_enabled: boolean;
        notify_cooldown_hours: number;
      }>;
      setSettings: (payload: {
        notify_threshold?: number;
        notify_enabled?: boolean;
        notify_cooldown_hours?: number;
      }) => Promise<{ ok: boolean }>;
      updateItemNotify: (
        itemId: number,
        settings: { notify_enabled: boolean; notify_threshold: number | null }
      ) => Promise<ItemRecord>;
    };
  }
}

export interface ItemRecord {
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
}

export interface HistoryPoint {
  date: string;
  price: number;
  min?: number;
}

export interface NotificationRecord {
  id: number;
  item_id: number;
  market_hash_name: string;
  change_percent: number;
  old_price: number;
  new_price: number;
  created_at: string;
  seen: number;
}

export {};
