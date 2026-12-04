const MOOD_PATTERNS = {
  focus: /工作状态|轻快记录|思考|毛笔|作画|画|折纸|魔方|拼图|演奏|钢琴|五子棋|看书|缝|待机|呼吸/,
  break: /待机|呼吸|伸懒腰|打瞌睡|沉眠|小憩|哼歌|咖啡|茶|吃|零食|撸猫|泡泡|秋千|赏月/,
};

export function pomodoroMood(pomodoro) {
  if (!pomodoro || pomodoro.status !== "running") return null;
  return pomodoro.phase === "focus" ? "focus" : "break";
}

export function chooseIdle(character, previous, random = Math.random, bundledOnly = false, mood = null) {
  const options = character.animations.filter(action => action.id !== character.coding &&
    (!bundledOnly || character.bundled.includes(action.id)));
  const different = options.filter(action => action.id !== previous);
  const pattern = mood ? MOOD_PATTERNS[mood] : null;
  const moodPool = pattern ? different.filter(action => pattern.test(action.id)) : [];
  const pool = moodPool.length >= 2 ? moodPool : different.length ? different : options;
  return pool[Math.min(pool.length - 1, Math.floor(random() * pool.length))];
}
export function playbackFrame(animation, elapsedMs, viewing) {
  const elapsedFrames = Math.floor(Math.max(0, elapsedMs) * animation.fps / 1000);
  const finished = !viewing && elapsedFrames >= animation.frameCount * 2;
  return { frame: finished ? animation.frameCount - 1 : elapsedFrames % animation.frameCount,
    finished, loops: Math.floor(elapsedFrames / animation.frameCount) };
}
