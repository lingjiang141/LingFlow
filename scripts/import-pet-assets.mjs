import { createHash } from "node:crypto";
import { mkdir, writeFile, readFile } from "node:fs/promises";
import path from "node:path";

// Pin the catalogue and each download to a reviewed upstream revision.
const revision = "df864c0c7db75857854740b301f6677e50d0b29c";
const origin = `https://raw.githubusercontent.com/hunmer/aboutme-pets/${revision}/`;
const destination = path.resolve("desktop/pet-assets");
const supported = ["dsh", "claude", "gpt", "gemini", "grok", "qwen", "glm", "kimi"];
const displayNames = { dsh: "DSH", claude: "Claude", gpt: "GPT", gemini: "Gemini", grok: "Grok", qwen: "Qwen", glm: "GLM", kimi: "Kimi" };
const defaultReferenceHeights = { dsh: 228, dsh1: 244, claude: 248, gpt: 264, gemini: 260, grok: 232, qwen: 252, glm: 276, kimi: 252 };
const closeupReferenceHeights = {
  "dsh1/缝扣子": 344,
  "gemini/吃大闸蟹": 328,
  "gemini/讨糖南瓜灯": 312,
  "qwen/扑克魔术": 316,
  "qwen/涮火锅": 324,
  "glm/吃大闸蟹": 348,
  "glm/吃长寿面": 328,
  "glm/拆礼物": 336,
  "glm/收红包": 312,
  "glm/讨糖南瓜灯": 332,
  "kimi/吃大闸蟹": 340,
  "kimi/吃腊八粥": 332,
};
const requested = process.argv.slice(2);
const characters = requested.length === 1 && requested[0] === "--all" ? supported : requested;
if (!characters.length || characters.some(id => !supported.includes(id)))
  throw Error(`Specify characters (${supported.join(" ")}) or --all`);
async function get(file, json = true) {
  const response = await fetch(origin + file.split("/").map(encodeURIComponent).join("/"), { signal: AbortSignal.timeout(30000) });
  if (!response.ok) throw Error(`${file}: HTTP ${response.status}`);
  return json ? response.json() : Buffer.from(await response.arrayBuffer());
}
async function readVerifiedLocal(target, expectedSize, expectedSha) {
  try {
    const bytes = await readFile(target);
    if (bytes.length !== expectedSize) return null;
    const sha = createHash("sha1").update(`blob ${bytes.length}\0`).update(bytes).digest("hex");
    return sha === expectedSha ? bytes : null;
  } catch (error) {
    if (error.code === "ENOENT") return null;
    throw error;
  }
}
const response = await fetch(`https://api.github.com/repos/hunmer/aboutme-pets/git/trees/${revision}?recursive=1`);
if (!response.ok) throw Error("Cannot read upstream asset index");
const tree = await response.json();
if (tree.truncated) throw Error("Incomplete asset index");
const files = new Map(tree.tree.map(file => [file.path, file]));
await mkdir(destination, { recursive: true });
let catalog = { revision, source: "https://github.com/hunmer/aboutme-pets", characters: [] };
try { catalog = JSON.parse(await readFile(path.join(destination, "catalog.json"), "utf8")); } catch (error) { if (error.code !== "ENOENT") throw error; }
catalog.revision = revision;
async function loadPackAnimations(packId, referenceOverride = null) {
  const [actions, manifest] = await Promise.all([get(`pets/${packId}/actions.json`), get(`pets/${packId}/manifest.json`)]);
  const animations = actions.animations.map(action => {
    const source = `pets/${packId}/${action.sources.webp}`;
    const entry = files.get(source);
    if (!entry || !source.startsWith(`pets/${packId}/spritesheet/`) || !source.endsWith(".webp")) throw Error("Invalid asset path");
    const clipHeight = closeupReferenceHeights[`${packId}/${action.id}`] ?? referenceOverride;
    return {
      id: action.id, name: action.name, source, sha: entry.sha, size: entry.size, ...action.spritesheet,
      ...(clipHeight != null ? { referenceHeight: clipHeight } : {}),
    };
  });
  return { animations, manifest };
}
for (const id of characters) {
  const existing = catalog.characters.find(character => character.id === id);
  const { animations: primaryAnimations, manifest } = await loadPackAnimations(id);
  let animations = primaryAnimations;
  if (id === "dsh") {
    const { animations: extraAnimations } = await loadPackAnimations("dsh1", defaultReferenceHeights.dsh1);
    const seen = new Set(animations.map(action => action.id));
    animations = [...animations, ...extraAnimations.filter(action => !seen.has(action.id))]
      .sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
  }
  const coding = animations.find(action => action.id === "写代码") ?? animations.find(action => action.name.includes("写代码"));
  const idle = animations.find(action => action.id === manifest.idleAnimationId) ?? animations.find(action => /待机|呼吸/.test(action.name));
  if (!coding || !idle) throw Error(`${id}: missing coding or idle animation`);
  const bundled = [...new Set([coding.id, idle.id, ...["东张西望", "超大伸懒腰"].filter(name => animations.some(action => action.id === name))])];
  for (const action of animations.filter(action => bundled.includes(action.id))) {
    const target = path.join(destination, action.sha + ".webp");
    if (await readVerifiedLocal(target, action.size, action.sha)) continue;
    const bytes = await get(action.source, false);
    const sha = createHash("sha1").update(`blob ${bytes.length}\0`).update(bytes).digest("hex");
    if (sha !== action.sha) throw Error("Asset checksum mismatch: " + action.source);
    await writeFile(target, bytes);
  }
  const referenceHeight = existing?.referenceHeight ?? defaultReferenceHeights[id];
  const character = { id, name: displayNames[id], coding: coding.id, idle: idle.id, bundled, animations,
    ...(referenceHeight != null ? { referenceHeight } : {}) };
  catalog.characters = supported.map(charId => charId === id ? character : catalog.characters.find(c => c.id === charId)).filter(Boolean);
  console.log(`${character.name}: ${animations.length} animations; coding=${coding.id}; bundled=${bundled.length}`);
}
await writeFile(path.join(destination, "catalog.json"), JSON.stringify(catalog, null, 2) + "\n");
for (const name of ["NOTICE.txt", "SOURCE-upstream.txt", "LICENSE-assets.txt", "LICENSE-code.txt"])
  await writeFile(path.join(destination, "DSH-" + name), await get(`pets/dsh/${name}`, false));
for (const name of ["NOTICE.txt", "BATCH-source.txt", "LICENSE-assets.txt", "LICENSE-code.txt"])
  await writeFile(path.join(destination, "DSH1-" + name), await get(`pets/dsh1/${name}`, false));
