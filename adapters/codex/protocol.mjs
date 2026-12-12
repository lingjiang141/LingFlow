// Keep MCP registration independent of the desktop helper and its process APIs.
export const threadIdPattern = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
export const standbyMs = 60000;
export const keepAliveMs = 6000;
