// 隔离视觉验证：spawn 一个独立的 Electron 实例（独立 dataDir / 端口 0 / 独立 userData），
// 截图四种主题、自定义窗口背景、成员卡背景，并断言页面无报错。
// 只读取本地产物，不触碰任何正在运行的服务。
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import assert from "node:assert/strict";

const root = path.resolve(".validation", "visual-" + Date.now());
mkdirSync(root, { recursive: true });
const env = {
  ...process.env,
  LINGFLOW_VISUAL_DIR: root,
  LINGFLOW_DATA_DIR: path.join(root, "data"),
};
delete env.ELECTRON_RUN_AS_NODE;
const exe = path.resolve("node_modules/electron/dist/electron.exe");
// 与桌面冒烟测试一致，避免被遮挡的隔离窗口停止出帧。
const flags = ["--disable-features=CalculateNativeWinOcclusion", "--disable-backgrounding-occluded-windows", "--disable-gpu"];
const child = spawn(exe, [...flags, path.join("scripts", "visual-main.cjs")], {
  env,
  windowsHide: true,
  stdio: ["ignore", "pipe", "pipe"],
});
let stderr = "";
let stdout = "";
child.stderr.on("data", (data) => {
  stderr += data;
});
child.stdout.on("data", (data) => {
  stdout += data;
});
const timer = setTimeout(() => {
  child.kill();
}, 180000);
const code = await new Promise((resolve, reject) => {
  child.once("error", reject);
  child.once("exit", resolve);
});
clearTimeout(timer);

const resultPath = path.join(root, "visual.json");
assert.ok(existsSync(resultPath), "缺少 visual.json（进程退出码 " + code + "）\n" + stderr);
const result = JSON.parse(readFileSync(resultPath, "utf8"));
assert.equal(result.fatal, undefined, "视觉脚本异常：" + result.fatal);
assert.equal(code, 0, "Electron 退出码 " + code + "\n" + stderr);

// 页面自身没有未捕获错误
assert.deepEqual(result.errors, [], "页面存在未捕获错误：" + JSON.stringify(result.errors));
// 顶栏主题按钮存在
assert.equal(result.themeButton, true, "左上角 Logo 下方缺少主题切换按钮");
// 对话框断言
assert.ok(result.dialogSummary, "窗口外观对话框未打开");
assert.equal(result.dialogSummary.open, true);
assert.equal(result.dialogSummary.themeCards, 8, "应展示 8 个预设主题");
assert.equal(result.dialogSummary.hasRange, 6, "图片位置、图片不透明度、两种通透度和磨砂度均可调");
assert.ok(result.dialogSummary.assets >= 1, "对话框里应列出已导入素材");

// 背景偏好在刷新后仍然生效
assert.equal(result.persisted.wallpaper, "1", "刷新后自定义窗口背景未恢复");
assert.equal(result.persisted.hasImage, true, "刷新后背景图未绘制");
assert.equal(result.persisted.backgroundSize, "cover", "背景图应使用 cover 等比铺满");
assert.ok(result.persisted.opacity > 0.5, "背景图透明度应大于 0.5");
assert.deepEqual(result.persisted.glass, { blur: 0, transparency: 39, panelTransparency: 100, autoContrast: true });
const controls = result.controls;
assert.deepEqual(controls.endpoints.map(item => item.glass.transparency), [0, 100], "文字衬底滑块应可到达两端");
for (const { glass, filters } of controls.endpoints) {
  assert.ok(glass.autoContrast, "滑动到两端应保留自动对比度偏好");
  assert.deepEqual(filters, ["none", "none"], "完全透明和不透明时工作台和预览均不应保留滤镜");
}
assert.notEqual(controls.initial.text, controls.text.text);
assert.equal(controls.initial.section, controls.text.section, "调节文字衬底不应改变大框");
assert.notEqual(controls.text.section, controls.panel.section);
assert.equal(controls.text.text, controls.panel.text, "调节大框不应改变文字衬底");
assert.equal(controls.initial.image, controls.panel.image, "两种通透度不应改动背景图");
assert.deepEqual(controls.panel, controls.manual, "切换自动对比度和磨砂度不应改写底色");
assert.deepEqual(controls.reloaded, { blur: 10, transparency: 23, panelTransparency: 71, autoContrast: false });

const { manual, dark, light, themes, darkFaded, lightFaded, opaque, clearDark, clearLight } = result.readingContrast;
assert.equal(themes.length, 8);
for (const { theme, panel, overlay, background, reading } of themes) {
  assert.deepEqual([panel, overlay, background], ["none", "none", "none"], theme + " 的大框应默认清晰透明");
  const filter = ["dark", "crimson"].includes(theme) ? "reading-dark" : "reading-light";
  assert.ok(reading.includes(filter), theme + " 的文字衬底应采用 " + filter);
}
for (const sample of [manual, dark, light, darkFaded, lightFaded, opaque, clearDark, clearLight]) {
  assert.ok(sample.gap[0] >= 245 && sample.gap[1] <= 10, "大框空隙应透出原图 " + JSON.stringify(sample));
}
assert.ok(manual.inside[0] > 215 && manual.inside[1] < 20, "手动模式应遵循文字衬底滑块");
assert.ok(dark.inside[0] < 90 && dark.inside[1] < 20, "暗色主题应只压暗亮处 " + dark.inside);
assert.ok(light.inside[0] > 240 && light.inside[1] > 175, "浅色主题应只提亮暗处 " + light.inside);
assert.ok(darkFaded.inside[0] > 175 && darkFaded.inside[0] < manual.inside[0] - 10, "暗色遮罩应随通透度渐隐 " + darkFaded.inside);
assert.ok(lightFaded.inside[1] > 35 && lightFaded.inside[1] < 90, "浅色遮罩应随通透度渐隐 " + lightFaded.inside);
assert.deepEqual(opaque.inside, [35, 35], "0% 时两侧均应显示不透明的深色主题衬底 #19212e");
for (const sample of [clearDark, clearLight])
  assert.deepEqual(sample.inside, sample.gap, "100% 时衬底下应显示原始背景像素");

// 窗口比例变化不变形
for (const [label, size] of [["narrow", result.narrow], ["wide", result.wide]]) {
  assert.equal(size.backgroundSize, "cover", label + " 截图时背景应保持 cover");
  assert.equal(size.backgroundPosition, "50% 50%", label + " 截图时背景位置应保持 50% 50%");
}
assert.notEqual(result.narrow.width, result.wide.width, "窗口宽度应发生变化");

// 截图产物
const required = [
  "01-dark",
  "02-theme-white",
  "02-theme-lavender",
  "02-theme-sky",
  "02-theme-mint",
  "02-theme-sugar",
  "02-theme-crimson",
  "02-theme-citrus",
  "03-wallpaper",
  "04-wallpaper-persisted",
  "05-theme-dialog",
  "09-narrow",
  "10-wide",
  "11-wide-collapsed",
  "12-snap-half-640x720",
  "13-snap-third-480x720",
  "14-snap-quarter-768x432",
  "15-snap-drawer-open",
  "16-task-detail-modal",
];
const names = new Set(result.shots.map((shot) => shot.name));
for (const name of required) assert.ok(names.has(name), "缺少截图 " + name);
assert.ok(result.layoutInteractions, "缺少 Win11 窗口自适应与弹窗空白返回验证结果");
assert.equal(result.layoutInteractions.wideCollapsed.sidebar, "collapsed");
assert.equal(result.layoutInteractions.wideCollapsed.mainLeft, 0);
assert.equal(result.layoutInteractions.wideCollapsed.scrollOverflow, false);
assert.equal(result.layoutInteractions.wideRestored, "expanded");
for (const size of result.layoutInteractions.win11Sizes) {
  assert.equal(size.sidebar, "collapsed", size.label + " 应自动收起侧边栏");
  assert.ok(size.scrollWidth <= size.clientWidth, `${size.label} 不应出现横向溢出: ${size.scrollWidth} > ${size.clientWidth}`);
}
assert.equal(result.layoutInteractions.drawerOpened.drawer, "open");
assert.equal(result.layoutInteractions.drawerOpened.backdropHidden, false);
assert.equal(result.layoutInteractions.drawerClosed.drawer, "closed");
assert.equal(result.layoutInteractions.drawerClosed.backdropHidden, true);
assert.equal(result.layoutInteractions.boardModalOpened, true);
assert.equal(result.layoutInteractions.boardModalClosedOnBackdrop, true);
assert.equal(result.layoutInteractions.noticeModalOpened, true);
assert.equal(result.layoutInteractions.noticeModalClosedOnBackdrop, true);
const roleReorder = result.layoutInteractions.roleReorder;
assert.ok(roleReorder && roleReorder.before.length >= 3, "成员卡数量不足，无法验证拖动排序");
assert.equal(roleReorder.quickRenameOpened, true, "短按成员名应仍能打开改名弹窗");
assert.equal(roleReorder.duringRoleDrag.bodyReordering, true, "长按拖动时 body 应进入排序态");
assert.equal(roleReorder.duringRoleDrag.draggingCount, 1, "长按拖动时应高亮当前被抓取成员卡");
assert.equal(roleReorder.duringRoleDrag.ghostCount, 1, "长按拖动时应出现浮动跟随卡片");
assert.equal(roleReorder.duringRoleDrag.dropLineCount, 1, "拖动经过目标卡片时应显示插入线");
assert.equal(roleReorder.duringRoleDrag.dropAfter, true);
assert.equal(roleReorder.renameOpenedAfterDrag, false, "长按拖动松开后不应误触改名弹窗");
assert.deepEqual(roleReorder.afterDrag, [
  roleReorder.before[1],
  roleReorder.before[2],
  roleReorder.before[0],
  ...roleReorder.before.slice(3),
]);
assert.deepEqual(roleReorder.persisted, roleReorder.afterDrag, "刷新后成员卡排列顺序应持久化保留");
assert.ok(result.shots.some((shot) => shot.name === "17-role-dragging"), "缺少成员卡拖动中截图");
assert.ok(result.shots.some((shot) => shot.name === "18-role-reordered"), "缺少成员卡重排后截图");
assert.deepEqual(result.screenshotErrors, [], "截图失败：" + JSON.stringify(result.screenshotErrors));
for (const shot of result.shots) {
  const file = path.join(root, shot.name + ".png");
  assert.ok(existsSync(file), "缺少截图文件 " + file);
  assert.ok(statSync(file).size > 8000, "截图文件过小（可能空白）" + file);
}

// 控制台不允许出现 CSP 违规、脚本加载失败、外观接口 404 之类的问题
const suspicious = (result.consoleErrors ?? []).filter((line) =>
  /Content Security Policy|Refused to|status of 404|Cannot use import statement|is not defined|Uncaught/i.test(line),
);
assert.deepEqual(suspicious, [], "控制台存在异常：" + JSON.stringify(suspicious));

// 成员卡外观（模块缺省时可通过 LINGFLOW_REQUIRE_CARDS=0 放宽，用于中间态调试）
const requireCards = process.env.LINGFLOW_REQUIRE_CARDS !== "0";
if (result.cardState) {
  assert.ok(result.roles.length >= 3, "角色卡数量不足");
  assert.ok(result.roles.every((role) => role.icon), "每张角色卡右上角都应有外观图标按钮");
  assert.ok(
    result.roles.every((role) => role.iconLabel.length > 0),
    "外观图标按钮需要有 aria-label",
  );
  const painted = result.cardState.cards.filter((card) => card.hasImage && card.opacity > 0.5);
  assert.ok(painted.length >= 1, "成员卡背景图未生效");
  assert.ok(
    result.cardState.cards.some((card) => card.color === "rgb(42, 33, 64)"),
    "成员卡自定义底色未生效",
  );
  assert.ok(result.shots.some((shot) => shot.name === "06-card-applied"), "缺少成员卡背景截图");
  assert.ok(result.shots.some((shot) => shot.name === "08-card-persisted"), "缺少成员卡持久化截图");
} else if (requireCards) {
  assert.fail("window.__lingflowCards 未接入，成员卡外观模块缺失");
}

console.log("Visual check verified: " + root);
console.log(
  "screenshots: " +
    result.shots.map((shot) => shot.name + "(" + shot.size.width + "x" + shot.size.height + ")").join(", "),
);
console.log(
  "theme=" + result.theme + " wallpaper=" + result.wallpaper + " assets=" + result.assetCount,
);
if (stdout.trim()) console.log(stdout.trim());
