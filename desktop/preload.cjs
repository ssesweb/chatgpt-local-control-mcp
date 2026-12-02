"use strict";

const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("mcpDesktop", {
  invoke: (action, payload) => ipcRenderer.invoke("mcp-desktop:invoke", action, payload),
  onState: (callback) => {
    const handler = (_event, state) => callback(state);
    ipcRenderer.on("mcp-desktop:state", handler);
    return () => ipcRenderer.removeListener("mcp-desktop:state", handler);
  },
  onAuditEvent: (callback) => {
    const handler = (_event, entry) => callback(entry);
    ipcRenderer.on("mcp-desktop:audit-event", handler);
    return () => ipcRenderer.removeListener("mcp-desktop:audit-event", handler);
  },
  onLogLine: (callback) => {
    const handler = (_event, entry) => callback(entry);
    ipcRenderer.on("mcp-desktop:log-line", handler);
    return () => ipcRenderer.removeListener("mcp-desktop:log-line", handler);
  },
  onUsage: (callback) => {
    const handler = (_event, usage) => callback(usage);
    ipcRenderer.on("mcp-desktop:usage", handler);
    return () => ipcRenderer.removeListener("mcp-desktop:usage", handler);
  },
});
