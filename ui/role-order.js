export const ROLE_ORDER_KEY = "lingflow.roleOrder.v1";

function sanitizeIds(ids) {
  if (!Array.isArray(ids)) return [];
  const seen = new Set();
  const clean = [];
  for (const raw of ids) {
    if (typeof raw !== "string") continue;
    const id = raw.trim();
    if (!id || seen.has(id)) continue;
    seen.add(id);
    clean.push(id);
  }
  return clean;
}

export function loadRoleOrderMap(storage = globalThis.localStorage) {
  try {
    const parsed = JSON.parse(storage?.getItem?.(ROLE_ORDER_KEY) ?? "null");
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    const result = {};
    for (const [projectId, ids] of Object.entries(parsed)) {
      const clean = sanitizeIds(ids);
      if (clean.length) result[projectId] = clean;
    }
    return result;
  } catch {
    return {};
  }
}

export function loadRoleOrder(projectId, storage = globalThis.localStorage) {
  if (!projectId) return [];
  return loadRoleOrderMap(storage)[projectId] ?? [];
}

export function saveRoleOrder(projectId, ids, storage = globalThis.localStorage) {
  if (!projectId) return [];
  const clean = sanitizeIds(ids);
  const map = loadRoleOrderMap(storage);
  if (clean.length) {
    map[projectId] = clean;
  } else {
    delete map[projectId];
  }
  try {
    storage?.setItem?.(ROLE_ORDER_KEY, JSON.stringify(map));
  } catch {}
  return clean;
}

export function orderedRoles(roles, orderIds) {
  const list = Array.isArray(roles) ? roles : [];
  const order = sanitizeIds(orderIds);
  if (!order.length) return [...list];
  const rank = new Map(order.map((id, index) => [id, index]));
  return [...list].sort((a, b) => (rank.get(a.id) ?? Infinity) - (rank.get(b.id) ?? Infinity));
}

export function moveRoleInOrder(orderIds, draggedId, targetId, after = false) {
  const clean = sanitizeIds(orderIds);
  if (!draggedId || !targetId || draggedId === targetId) return clean;
  const remaining = clean.filter((id) => id !== draggedId);
  const targetIndex = remaining.indexOf(targetId);
  if (targetIndex === -1) return clean;
  remaining.splice(after ? targetIndex + 1 : targetIndex, 0, draggedId);
  return remaining;
}

function normalizeRect(entry) {
  const rect = entry?.rect ?? entry;
  const left = Number(rect?.left ?? 0);
  const top = Number(rect?.top ?? 0);
  const width = Number(rect?.width ?? Math.max(0, Number(rect?.right ?? left) - left));
  const height = Number(rect?.height ?? Math.max(0, Number(rect?.bottom ?? top) - top));
  const right = Number(rect?.right ?? left + width);
  const bottom = Number(rect?.bottom ?? top + height);
  return { id: entry.id, left, top, right, bottom, width, height };
}

function rectDistanceSquared(rect, x, y) {
  const cx = Math.max(rect.left, Math.min(x, rect.right));
  const cy = Math.max(rect.top, Math.min(y, rect.bottom));
  const dx = x - cx;
  const dy = y - cy;
  return dx * dx + dy * dy;
}

export function resolveRoleDropAxis(items) {
  const normalized = (Array.isArray(items) ? items : []).map(normalizeRect);
  for (let i = 0; i < normalized.length; i += 1) {
    for (let j = i + 1; j < normalized.length; j += 1) {
      const a = normalized[i];
      const b = normalized[j];
      const rowTolerance = Math.max(12, Math.min(a.height, b.height) * 0.5);
      if (Math.abs(a.top - b.top) < rowTolerance && Math.abs(a.left - b.left) > 4) {
        return "x";
      }
    }
  }
  return "y";
}

/**
 * Resolve which sibling role card and edge a pointer coordinate maps to in a 2D CSS Grid or 1-column list.
 * Returns `{ id, after, axis }` or `null` when over the dragged slot or outside the grid margin.
 */
export function findRoleDropTarget(items, draggedId, clientX, clientY, maxGapDistance = 120) {
  const normalized = (Array.isArray(items) ? items : []).map(normalizeRect).filter((item) => item.id);
  if (normalized.length < 2) return null;

  const axis = resolveRoleDropAxis(normalized);
  const toResult = (rect) => {
    const after = axis === "x"
      ? clientX > rect.left + rect.width / 2
      : clientY > rect.top + rect.height / 2;
    return { id: rect.id, after, axis };
  };

  for (const rect of normalized) {
    const inside = clientX >= rect.left && clientX <= rect.right && clientY >= rect.top && clientY <= rect.bottom;
    if (inside) {
      return rect.id === draggedId ? null : toResult(rect);
    }
  }

  let nearest = null;
  let bestDistSq = maxGapDistance * maxGapDistance;
  const draggedRect = normalized.find((item) => item.id === draggedId);
  const draggedDistSq = draggedRect ? rectDistanceSquared(draggedRect, clientX, clientY) : Infinity;

  for (const rect of normalized) {
    if (rect.id === draggedId) continue;
    const distSq = rectDistanceSquared(rect, clientX, clientY);
    if (distSq < bestDistSq) {
      bestDistSq = distSq;
      nearest = rect;
    }
  }

  if (!nearest || draggedDistSq < bestDistSq) return null;
  return toResult(nearest);
}
