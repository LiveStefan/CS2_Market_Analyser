const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('api', {
  listItems: () => ipcRenderer.invoke('items:list'),
  addItem: (marketHashName) => ipcRenderer.invoke('items:add', marketHashName),
  refreshItem: (itemId) => ipcRenderer.invoke('items:refresh', itemId),
  refreshAll: () => ipcRenderer.invoke('items:refreshAll'),
  deleteItem: (itemId) => ipcRenderer.invoke('items:delete', itemId),
  getHistory: (itemId, limit) => ipcRenderer.invoke('history:get', itemId, limit),
  getMeta: (key) => ipcRenderer.invoke('meta:get', key),
  getNotifications: () => ipcRenderer.invoke('notify:get'),
  markNotificationsSeen: () => ipcRenderer.invoke('notify:markAllSeen'),
  getSettings: () => ipcRenderer.invoke('settings:get'),
  setSettings: (payload) => ipcRenderer.invoke('settings:set', payload),
  updateItemNotify: (itemId, settings) =>
    ipcRenderer.invoke('items:notifyUpdate', itemId, settings),
});
