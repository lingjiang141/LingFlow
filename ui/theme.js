// 窗口外观：左上角 Logo 下方的主题切换按钮、预设主题与自定义窗口背景图。
import {
  DEFAULT_GLASS,
  DEFAULT_OPACITY,
  PREF,
  THEMES,
  normalizeGlass,
  normalizeImage,
  openAppearanceDialog,
  paintImage,
  paletteIcon,
  readPref,
  writePref,
} from "./appearance.js";

const DEFAULT_THEME = "dark";
const THEME_IDS = new Set(THEMES.map((theme) => theme.id));

let theme = DEFAULT_THEME;
let wallpaper = null;
let glass = { ...DEFAULT_GLASS };
let syncButton = () => {};

function describe(themeId) {
  return THEMES.find((item) => item.id === themeId) ?? THEMES[0];
}

function applyTheme(themeId) {
  theme = THEME_IDS.has(themeId) ? themeId : DEFAULT_THEME;
  document.documentElement.dataset.theme = theme;
  window.lingflowDesktop?.setTheme?.(theme);
}

function applyWallpaper(image) {
  wallpaper = normalizeImage(image);
  // 比例变化时由 background-size: cover 自适应，这里只负责定位与透明度。
  paintImage(document.getElementById("window-background"), wallpaper);
  document.documentElement.dataset.wallpaper = wallpaper ? "1" : "0";
}

function applyGlass(value) {
  glass = normalizeGlass(value);
  const root = document.documentElement;
  const readingAlpha = 100 - glass.transparency;
  // 默认值以内保持原来的对比度。继续调透明时，让遮罩、降噪和底色一起淡出。
  const strength = Math.min(1, readingAlpha / (100 - DEFAULT_GLASS.transparency));
  root.dataset.autoContrast = glass.autoContrast && readingAlpha > 0 && readingAlpha < 100 ? "1" : "0";
  root.style.setProperty("--lf-panel-filter", glass.blur ? `blur(${glass.blur}px)` : "none");
  root.style.setProperty("--lf-panel-alpha", 100 - glass.panelTransparency + "%");
  root.style.setProperty("--lf-reading-alpha", readingAlpha + "%");
  root.style.setProperty("--lf-reading-strength", String(strength));
}

function save() {
  writePref(PREF.theme, { theme, wallpaper, glass });
}

function load() {
  const value = readPref(PREF.theme, null);
  const glass = normalizeGlass(value?.glass);
  // 旧版保存主题时也写入默认的 10px 磨砂。只迁移旧默认值，保留已调过的参数。
  if (value?.glass?.panelTransparency === undefined && glass.blur === 10) glass.blur = DEFAULT_GLASS.blur;
  return {
    theme: THEME_IDS.has(value?.theme) ? value.theme : DEFAULT_THEME,
    wallpaper: normalizeImage(value?.wallpaper),
    glass,
  };
}

function openEditor() {
  openAppearanceDialog({
    title: "窗口外观",
    description:
      "选择主题或导入背景图。大框与文字衬底的通透度可分别调整，设置自动保存在本机。",
    theme,
    image: wallpaper,
    glass,
    onChange(next, reason) {
      if (reason === "theme" || reason === "reset") applyTheme(next.theme);
      if (reason !== "glass" && reason !== "theme") applyWallpaper(next.image);
      if (reason === "glass" || reason === "reset") applyGlass(next.glass);
      save();
      syncButton();
    },
    onReset() {},
    resetState: { theme: DEFAULT_THEME, image: null, glass: { ...DEFAULT_GLASS } },
  });
}

function mountButton() {
  const dock = document.getElementById("theme-dock");
  if (!dock) return;
  const button = document.createElement("button");
  button.id = "theme-button";
  button.className = "theme-button";
  button.type = "button";

  const glyph = document.createElement("span");
  glyph.className = "theme-glyph";
  glyph.append(paletteIcon());

  const label = document.createElement("span");
  label.className = "theme-label";

  const swatches = document.createElement("span");
  swatches.className = "theme-swatches";
  for (let index = 0; index < 3; index += 1) swatches.append(document.createElement("i"));

  const chevron = document.createElement("span");
  chevron.className = "theme-chevron";
  chevron.textContent = "▾";

  button.append(glyph, label, swatches, chevron);
  button.addEventListener("click", openEditor);
  dock.replaceChildren(button);

  syncButton = () => {
    const current = describe(theme);
    label.textContent = current.name;
    button.dataset.appearance = theme;
    const dots = [...swatches.children];
    const colors = wallpaper ? ["#6f7d96", ...(current.colors ?? []).slice(1)] : current.colors ?? [];
    dots.forEach((dot, index) => {
      dot.style.background = colors[index] ?? "transparent";
    });
    swatches.classList.toggle("is-custom", Boolean(wallpaper));
    button.title = wallpaper
      ? "窗口外观 · " + current.name + " + 自定义背景图"
      : "切换窗口主题 · 当前" + current.name;
    button.setAttribute("aria-label", button.title);
  };
  syncButton();
}

export function setTheme(themeId) {
  applyTheme(themeId);
  save();
  syncButton();
  return theme;
}

export function setWallpaper(value) {
  applyWallpaper(value);
  save();
  syncButton();
  return wallpaper ? { ...wallpaper } : null;
}

export function setGlass(value) {
  applyGlass(value ? { ...glass, ...value } : DEFAULT_GLASS);
  save();
  return { ...glass };
}

const preference = load();
applyTheme(preference.theme);
applyWallpaper(preference.wallpaper);
applyGlass(preference.glass);

if (document.readyState === "loading") {
  document.addEventListener("DOMContentLoaded", mountButton, { once: true });
} else {
  mountButton();
}

// 供桌面端视觉验证脚本驱动，普通使用不需要触碰。
window.__lingflowAppearance = {
  get theme() {
    return theme;
  },
  get wallpaper() {
    return wallpaper ? { ...wallpaper } : null;
  },
  get glass() {
    return { ...glass };
  },
  defaultOpacity: DEFAULT_OPACITY,
  themes: THEMES.map((item) => item.id),
  setTheme,
  setWallpaper,
  setGlass,
  open: openEditor,
};
