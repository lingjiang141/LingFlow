const { contextBridge, ipcRenderer } = require("electron");
let previous;
let previousTheme;
contextBridge.exposeInMainWorld("lingflowDesktop", {
  pickDirectory: () => ipcRenderer.invoke("lingflow-desktop:directory"),
  initialSelection: () => ipcRenderer.invoke("lingflow-desktop:selection"),
  // Keep the button API compatible with workbenches served by older bridges.
  showPet: () => ipcRenderer.send("lingflow-pet:toggle"),
  onSelection: callback => { ipcRenderer.on("lingflow-pet:selection-changed", (_event, selection) => callback(selection)); },
  select: selection => {
    const value = JSON.stringify(selection);
    if (value === previous) return;
    previous = value;
    ipcRenderer.send("lingflow-pet:selection", selection);
  },
  setTheme: theme => {
    if (typeof theme !== "string" || theme === previousTheme) return;
    previousTheme = theme;
    ipcRenderer.send("lingflow-pet:theme", theme);
  },
});
