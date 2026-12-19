const FOCUS_PRESETS = [15, 25, 45];
const BREAK_PRESETS = [5, 10];
const LONG_BREAK_MINUTES = 15;
const ROUNDS_PER_CYCLE = 4;

function localDateKey(now = Date.now()) {
  const date = new Date(now);
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

function clampMinutes(value, fallback, min = 1, max = 120) {
  return Number.isInteger(value) && value >= min && value <= max ? value : fallback;
}

function phaseDurationMs(state, phase = state.phase) {
  if (phase === "shortBreak") return state.breakMinutes * 60000;
  if (phase === "longBreak") return state.longBreakMinutes * 60000;
  return state.focusMinutes * 60000;
}

function nextBreakPhase(round) {
  return round > 0 && round % ROUNDS_PER_CYCLE === 0 ? "longBreak" : "shortBreak";
}

function normalizePomodoro(saved, now) {
  return restorePomodoro(saved, now).state;
}

function restorePomodoro(saved = {}, now = Date.now()) {
  const today = localDateKey(now);
  const focusMinutes = clampMinutes(saved?.focusMinutes, 25, 1, 90);
  const breakMinutes = clampMinutes(saved?.breakMinutes, 5, 1, 30);
  const longBreakMinutes = clampMinutes(saved?.longBreakMinutes, LONG_BREAK_MINUTES, 1, 60);
  const phase = ["focus", "shortBreak", "longBreak"].includes(saved?.phase) ? saved.phase : "focus";
  const sameDay = saved?.date === today;
  const completedToday = sameDay && Number.isInteger(saved?.completedToday) && saved.completedToday >= 0 ? saved.completedToday : 0;
  const round = Number.isInteger(saved?.round) && saved.round >= 0 ? saved.round : 0;
  const muted = Boolean(saved?.muted);
  const autoAdvance = Boolean(saved?.autoAdvance);
  const visible = Boolean(saved?.visible);
  let base = {
    visible,
    phase,
    status: ["idle", "running", "paused", "completed"].includes(saved?.status) ? saved.status : "idle",
    focusMinutes,
    breakMinutes,
    longBreakMinutes,
    date: today,
    completedToday,
    round,
    muted,
    autoAdvance,
    remainingMs: phaseDurationMs({ focusMinutes, breakMinutes, longBreakMinutes }, phase),
    targetEndAt: null,
    lastCompletedPhase: ["focus", "shortBreak", "longBreak"].includes(saved?.lastCompletedPhase) ? saved.lastCompletedPhase : null,
  };
  const maxDuration = phaseDurationMs(base);
  if (base.status === "paused" && Number.isFinite(saved?.remainingMs)) {
    base.remainingMs = Math.max(0, Math.min(maxDuration, Math.round(saved.remainingMs)));
  } else if (base.status === "running" && Number.isFinite(saved?.targetEndAt)) {
    const remaining = Math.round(saved.targetEndAt - now);
    if (remaining > 0) {
      base.remainingMs = Math.min(maxDuration, remaining);
      base.targetEndAt = saved.targetEndAt;
    } else {
      return advanceCompletedPhase(base, now);
    }
  } else if (base.status === "completed") {
    base.remainingMs = maxDuration;
  } else {
    base.status = "idle";
  }
  return { state: base, transitioned: null };
}

function advanceCompletedPhase(state, now = Date.now()) {
  const finishedPhase = state.phase;
  const today = localDateKey(now);
  const completedToday = (state.date === today ? state.completedToday : 0) + (finishedPhase === "focus" ? 1 : 0);
  const round = finishedPhase === "focus" ? state.round + 1 : state.round;
  const upcomingPhase = finishedPhase === "focus" ? nextBreakPhase(round) : "focus";
  const nextBase = {
    ...state,
    date: today,
    completedToday,
    round,
    phase: upcomingPhase,
    lastCompletedPhase: finishedPhase,
  };
  const nextDuration = phaseDurationMs(nextBase, upcomingPhase);
  if (state.autoAdvance) {
    return {
      transitioned: { finishedPhase, nextPhase: upcomingPhase, completedToday, round, autoStarted: true },
      state: {
        ...nextBase,
        status: "running",
        remainingMs: nextDuration,
        targetEndAt: now + nextDuration,
      },
    };
  }
  return {
    transitioned: { finishedPhase, nextPhase: upcomingPhase, completedToday, round, autoStarted: false },
    state: {
      ...nextBase,
      status: "completed",
      remainingMs: nextDuration,
      targetEndAt: null,
    },
  };
}

function formatClock(ms) {
  const seconds = Math.max(0, Math.ceil(ms / 1000));
  const mins = Math.floor(seconds / 60);
  const secs = seconds % 60;
  return `${String(mins).padStart(2, "0")}:${String(secs).padStart(2, "0")}`;
}

function phaseTitle(phase) {
  if (phase === "shortBreak") return "短休";
  if (phase === "longBreak") return "长休";
  return "专注";
}

function pomodoroSnapshot(state, now = Date.now()) {
  const normalized = state.date === localDateKey(now) ? state : normalizePomodoro(state, now);
  const totalMs = phaseDurationMs(normalized);
  const remainingMs = normalized.status === "running" && Number.isFinite(normalized.targetEndAt)
    ? Math.max(0, normalized.targetEndAt - now)
    : normalized.status === "completed"
      ? totalMs
      : normalized.remainingMs;
  const progress = normalized.status === "completed"
    ? 100
    : totalMs > 0
      ? Math.max(0, Math.min(100, Math.round((1 - remainingMs / totalMs) * 100)))
      : 0;
  const cycleIndex = normalized.round % ROUNDS_PER_CYCLE;
  return {
    ...normalized,
    totalMs,
    remainingMs,
    progress,
    clock: formatClock(remainingMs),
    phaseLabel: phaseTitle(normalized.phase),
    cycleDone: cycleIndex === 0 && normalized.round > 0 && normalized.phase !== "focus" ? ROUNDS_PER_CYCLE : cycleIndex,
    roundsPerCycle: ROUNDS_PER_CYCLE,
    presets: { focus: FOCUS_PRESETS, break: BREAK_PRESETS },
  };
}

function pomodoroCommand(current, action = {}, now = Date.now()) {
  let state = current?.date === localDateKey(now) ? { ...current } : normalizePomodoro(current, now);
  let transitioned = null;
  const type = action.type;

  if (type === "tick") {
    if (state.status === "running" && Number.isFinite(state.targetEndAt) && now >= state.targetEndAt) {
      ({ state, transitioned } = advanceCompletedPhase(state, now));
    }
    return { state, transitioned };
  }

  if (type === "start") {
    const duration = state.status === "paused" && state.remainingMs > 0 ? state.remainingMs : phaseDurationMs(state);
    state = { ...state, status: "running", remainingMs: duration, targetEndAt: now + duration, lastCompletedPhase: null };
  } else if (type === "pause") {
    if (state.status === "running") {
      const remainingMs = Number.isFinite(state.targetEndAt) ? Math.max(1000, state.targetEndAt - now) : state.remainingMs;
      state = { ...state, status: "paused", remainingMs, targetEndAt: null };
    }
  } else if (type === "resume") {
    if (state.status === "paused") {
      const remainingMs = Math.max(1000, state.remainingMs || phaseDurationMs(state));
      state = { ...state, status: "running", remainingMs, targetEndAt: now + remainingMs };
    }
  } else if (type === "toggle") {
    return pomodoroCommand(state, { type: state.status === "running" ? "pause" : state.status === "paused" ? "resume" : "start" }, now);
  } else if (type === "reset") {
    state = { ...state, status: "idle", remainingMs: phaseDurationMs(state), targetEndAt: null, lastCompletedPhase: null };
  } else if (type === "skip") {
    const nextPhase = state.phase === "focus" ? nextBreakPhase(state.round) : "focus";
    state = {
      ...state,
      phase: nextPhase,
      status: "idle",
      remainingMs: phaseDurationMs(state, nextPhase),
      targetEndAt: null,
      lastCompletedPhase: null,
    };
  } else if (type === "phase" && ["focus", "shortBreak", "longBreak"].includes(action.phase)) {
    state = {
      ...state,
      phase: action.phase,
      status: "idle",
      remainingMs: phaseDurationMs(state, action.phase),
      targetEndAt: null,
      lastCompletedPhase: null,
    };
  } else if (type === "visible") {
    const visible = action.visible != null ? Boolean(action.visible) : !state.visible;
    if (!visible && state.status === "running") {
      const remainingMs = Number.isFinite(state.targetEndAt) ? Math.max(1000, state.targetEndAt - now) : state.remainingMs;
      state = { ...state, visible, status: "paused", remainingMs, targetEndAt: null };
    } else {
      state = { ...state, visible };
    }
  } else if (type === "configure") {
    const focusMinutes = action.focusMinutes != null ? clampMinutes(action.focusMinutes, state.focusMinutes, 1, 90) : state.focusMinutes;
    const breakMinutes = action.breakMinutes != null ? clampMinutes(action.breakMinutes, state.breakMinutes, 1, 30) : state.breakMinutes;
    const muted = action.muted != null ? Boolean(action.muted) : state.muted;
    const autoAdvance = action.autoAdvance != null ? Boolean(action.autoAdvance) : state.autoAdvance;
    const next = { ...state, focusMinutes, breakMinutes, muted, autoAdvance };
    if (state.status === "idle" || state.status === "completed") {
      next.remainingMs = phaseDurationMs(next);
      next.targetEndAt = null;
    }
    state = next;
  }

  return { state, transitioned };
}

module.exports = {
  FOCUS_PRESETS,
  BREAK_PRESETS,
  LONG_BREAK_MINUTES,
  ROUNDS_PER_CYCLE,
  localDateKey,
  normalizePomodoro,
  restorePomodoro,
  pomodoroSnapshot,
  pomodoroCommand,
  phaseDurationMs,
  phaseTitle,
  formatClock,
};
