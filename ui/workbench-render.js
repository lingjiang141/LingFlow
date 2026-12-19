import { isHistoricalTicket, roundProgress } from "./spec-board.js";

// Keep only the rows on the current page. Each signature covers the visible
// fields and the arguments captured by the controls on that row.
const mounted = new WeakMap();

export function renderRows(parent, items, keyOf, inputs, create, update) {
  const previous = mounted.get(parent) ?? new Map();
  const next = new Map();
  let focus;
  for (const item of items) {
    const key = keyOf(item);
    const old = previous.get(key);
    const signature = JSON.stringify(inputs(item));
    if (old && old.signature === signature) {
      update?.(old.element, item);
      next.set(key, old);
      continue;
    }
    const element = create(item, old?.element);
    update?.(element, item);
    next.set(key, { signature, element });
    const active = parent.ownerDocument?.activeElement;
    if (old && old.element !== element && active && old.element.contains(active)) {
      if (active === old.element) focus = element;
      else {
        const controls = [...element.querySelectorAll("button, select")];
        focus = controls.find(control => control.tagName === active.tagName &&
          (active.tagName === "SELECT" || (active.className ? control.className === active.className : control.textContent === active.textContent)));
      }
    }
  }
  for (const [key, row] of previous)
    if (next.get(key)?.element !== row.element) row.element.remove();
  let cursor = parent.firstChild;
  for (const { element } of next.values()) {
    if (cursor !== element) {
      if (element.parentNode === parent && parent.moveBefore) parent.moveBefore(element, cursor);
      else parent.insertBefore(element, cursor);
    }
    cursor = element.nextSibling;
  }
  mounted.set(parent, next);
  focus?.focus({ preventScroll: true });
}

// Compare the board projection only. Detail and notice actions resolve the
// current ticket by ID, so a new receipt never needs to invalidate the board.
export function sameBoardTasks(previous, tasks) {
  return previous === tasks || previous.length === tasks.length && tasks.every((task, i) => {
    const prior = previous[i];
    return task.id === prior.id && task.projectId === prior.projectId && task.requirementId === prior.requirementId &&
      task.state === prior.state && task.risk === prior.risk && task.ticketKey === prior.ticketKey && task.testMode === prior.testMode &&
      task.title === prior.title && task.progress === prior.progress && task.waitReason === prior.waitReason &&
      Boolean(task.deliveredAt) === Boolean(prior.deliveredAt) && isHistoricalTicket(task) === isHistoricalTicket(prior) &&
      task.sources?.spec?.file === prior.sources?.spec?.file && task.sources?.spec?.digest === prior.sources?.spec?.digest &&
      JSON.stringify(task.blockedBy) === JSON.stringify(prior.blockedBy);
  });
}

// A requirement can span several frozen specs. Check all its tickets without
// scanning the entire project for every visible round.
export function readyRounds(visible, tasks, planned) {
  const names = new Map();
  for (const task of visible)
    if (task.state === "trial" && task.requirementId) names.set(task.requirementId, task.ticketKey ?? task.title);
  if (!names.size) return [];
  const members = Map.groupBy(tasks, t => t.requirementId);
  const pending = Map.groupBy(planned, t => t.requirementId);
  return [...names].filter(([id]) => roundProgress(members.get(id) ?? [], pending.get(id), id).state === "ready");
}
