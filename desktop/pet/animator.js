import { chooseIdle, playbackFrame } from "./animation-policy.js";
import { subjectBounds } from "./subject-scale.js";

// Find the union of alpha bounds over every frame, so props are not cropped.
function cropBounds(bitmap, animation, source) {
  const fw = Math.ceil(source.frameWidth / 4), fh = Math.ceil(source.frameHeight / 4);
  const sx = animation.frameWidth / fw, sy = animation.frameHeight / fh;
  const scratch = document.createElement("canvas");
  scratch.width = fw * animation.columns; scratch.height = fh * animation.rows;
  const context = scratch.getContext("2d", { willReadFrequently: true });
  context.drawImage(bitmap, 0, 0, scratch.width, scratch.height);
  const pixels = context.getImageData(0, 0, scratch.width, scratch.height).data;
  const subject = subjectBounds(pixels, scratch.width, fw, fh, animation.columns, animation.frameCount);
  let left = fw, top = fh, right = 0, bottom = 0;
  for (let y = 0; y < scratch.height; y++) for (let x = 0; x < scratch.width; x++) {
    const frame = Math.floor(y / fh) * animation.columns + Math.floor(x / fw);
    if (frame >= animation.frameCount || pixels[(y * scratch.width + x) * 4 + 3] < 30) continue;
    const px = x % fw, py = y % fh;
    left = Math.min(left, px); right = Math.max(right, px); top = Math.min(top, py); bottom = Math.max(bottom, py);
  }
  scratch.width = scratch.height = 1;
  if (right <= left) return { x: 0, y: 0, width: animation.frameWidth, height: animation.frameHeight };
  const x = Math.max(0, (left - 2) * sx), y = Math.max(0, (top - 2) * sy);
  return { x, y, width: Math.min(animation.frameWidth, (right + 3) * sx) - x,
    height: Math.min(animation.frameHeight, (bottom + 3) * sy) - y,
    subject: { centerX: subject.centerX * sx, bottom: subject.bottom * sy, height: subject.height * sy } };
}

// The sprite occupies a 170 CSS pixel canvas. Keep transparent overscan and
// whole frame boundaries, with at most 32 MiB per retained RGBA sheet on HiDPI.
export function displayFrames(source, density) {
  const pixels = source.frameWidth * source.frameHeight * source.columns * source.rows;
  const scale = Math.min(1, 180 * density / source.frameHeight, Math.sqrt(32 * 1024 ** 2 / (4 * pixels)));
  return { frameWidth: Math.max(1, Math.floor(source.frameWidth * scale)),
    frameHeight: Math.max(1, Math.floor(source.frameHeight * scale)) };
}

export class PetAnimator {
  constructor(canvas, api, catalog) {
    this.canvas = canvas; this.api = api; this.catalog = catalog; this.generation = 0;
    document.addEventListener("visibilitychange", () => {
      if (document.hidden) { this.pausedAt = performance.now(); this.cancelFrame(); }
      else if (this.current) {
        if (this.pausedAt) this.started += performance.now() - this.pausedAt;
        this.pausedAt = null; this.draw(this.generation);
      }
    });
  }
  cancelFrame() {
    clearTimeout(this.frameTimer);
    cancelAnimationFrame(this.raf);
  }
  async load(character, animation, generation = this.generation, prefetch = false) {
    const result = await this.api.image(character.id, animation.id);
    if (generation !== this.generation) throw Error("Animation request replaced");
    // Fetch early for slow connections, but retain only compressed bytes
    // until the current action is nearly finished (two full playbacks).
    if (prefetch && this.remaining() > 2000) {
      await new Promise(resolve => { this.resumeDecode = resolve; });
      if (generation !== this.generation) throw Error("Animation request replaced");
    }
    const frames = displayFrames(animation, devicePixelRatio || 1);
    const bitmap = await createImageBitmap(new Blob([result.bytes], { type: "image/webp" }), {
      resizeWidth: frames.frameWidth * animation.columns, resizeHeight: frames.frameHeight * animation.rows, resizeQuality: "high",
    });
    if (generation !== this.generation) { bitmap.close(); throw Error("Animation request replaced"); }
    const reference = animation.referenceHeight ?? character.referenceHeight;
    const scaled = { ...animation, ...frames, referenceHeight: reference && reference * frames.frameHeight / animation.frameHeight };
    try { return { bitmap, animation: scaled, character: character.id, crop: cropBounds(bitmap, scaled, animation) }; }
    catch (error) { bitmap.close(); throw error; }
  }
  async setMode(characterId, viewing, mood = null) {
    const moodChanged = this.mood !== mood;
    this.mood = mood;
    if (this.character?.id === characterId && this.viewing === viewing) {
      if (moodChanged && !this.viewing && this.current && !this.next) this.prefetch(this.generation);
      return;
    }
    const generation = ++this.generation;
    this.cancelFrame();
    this.resumeDecode?.();
    this.resumeDecode = null;
    this.next?.bitmap.close(); this.next = null;
    this.character = this.catalog.characters.find(character => character.id === characterId);
    this.viewing = viewing;
    const action = viewing ? this.character.animations.find(action => action.id === this.character.coding) : chooseIdle(this.character, null, Math.random, true, this.mood);
    try {
      const loaded = await this.load(this.character, action);
      if (generation !== this.generation) { loaded.bitmap.close(); return; }
      this.current?.bitmap.close(); this.current = loaded;
      this.started = performance.now(); this.lastFrame = -1;
      this.pausedAt = document.hidden ? this.started : null;
      this.prefetch(generation); this.draw(generation);
    } catch {
      if (generation === this.generation) this.canvas.dataset.error = "动画暂不可用";
    }
  }
  prefetch(generation) {
    if (this.viewing || this.prefetching === generation) return;
    this.prefetching = generation;
    const character = this.character;
    const target = chooseIdle(character, this.current.animation.id, Math.random, false, this.mood);
    void this.load(character, target, generation, true).catch(error => {
      if (generation !== this.generation) throw error;
      return this.load(character, chooseIdle(character, this.current?.animation.id, Math.random, true, this.mood), generation, true);
    })
      .then(next => { if (generation !== this.generation) next.bitmap.close(); else this.next = next; }).catch(() => {})
      .finally(() => { if (this.prefetching === generation) this.prefetching = null; });
  }
  remaining() {
    const { frameCount, fps } = this.current.animation;
    return this.started + 2000 * frameCount / fps - performance.now();
  }
  draw(generation) {
    if (generation !== this.generation || document.hidden) return;
    if (this.resumeDecode && this.remaining() <= 2000) {
      this.resumeDecode();
      this.resumeDecode = null;
    }
    let position = playbackFrame(this.current.animation, performance.now() - this.started, this.viewing);
    if (position.finished && this.next) {
      this.current.bitmap.close(); this.current = this.next; this.next = null;
      this.started = performance.now(); this.lastFrame = -1;
      this.prefetch(generation); position = playbackFrame(this.current.animation, 0, false);
    }
    if (position.frame !== this.lastFrame) {
      this.lastFrame = position.frame;
      const { bitmap, animation, crop } = this.current;
      const ratio = devicePixelRatio || 1;
      if (this.canvas.width !== Math.round(184 * ratio)) { this.canvas.width = Math.round(184 * ratio); this.canvas.height = Math.round(170 * ratio); }
      const context = this.canvas.getContext("2d"); context.setTransform(ratio, 0, 0, ratio, 0, 0); context.clearRect(0, 0, 184, 170);
      context.imageSmoothingEnabled = true; context.imageSmoothingQuality = "high";
      const subject = crop.subject ?? { centerX: crop.x + crop.width / 2, bottom: crop.y + crop.height, height: crop.height };
      const scale = 128 / (animation.referenceHeight ?? subject.height);
      const dx = 92 + (crop.x - subject.centerX) * scale;
      let dy = 162 + (crop.y - subject.bottom) * scale;
      const subjTop = dy + (subject.bottom - subject.height - crop.y) * scale;
      const subjBottom = dy + (subject.bottom - crop.y) * scale;
      if (subjTop < 0) dy -= subjTop;
      else if (subjBottom > 170) dy -= subjBottom - 170;
      context.drawImage(bitmap, position.frame % animation.columns * animation.frameWidth + crop.x,
        Math.floor(position.frame / animation.columns) * animation.frameHeight + crop.y, crop.width, crop.height,
        dx, dy, crop.width * scale, crop.height * scale);
      this.canvas.dataset.subjectHeight = String(Math.round(subject.height * scale));
      this.canvas.dataset.bitmapBytes = String(bitmap.width * bitmap.height * 4);
      this.canvas.dataset.animation = animation.id;
      this.canvas.dataset.character = this.current.character;
      this.canvas.dataset.frame = String(position.frame);
      this.canvas.dataset.loops = String(position.loops);
      delete this.canvas.dataset.error;
    }
    // The bundled animations are 12 fps. Wake just before the next frame
    // instead of polling on every monitor refresh, even on 144 Hz screens.
    const duration = 1000 / this.current.animation.fps;
    const remaining = duration - (performance.now() - this.started) % duration;
    this.frameTimer = setTimeout(() => {
      this.raf = requestAnimationFrame(() => this.draw(generation));
    }, Math.max(0, remaining - 16));
  }
}
