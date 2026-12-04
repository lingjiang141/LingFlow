import test from "node:test";
import assert from "node:assert/strict";
import {
  ROLE_ORDER_KEY,
  findRoleDropTarget,
  loadRoleOrder,
  moveRoleInOrder,
  orderedRoles,
  resolveRoleDropAxis,
  saveRoleOrder,
} from "../ui/role-order.js";

function memoryStorage(initial = {}) {
  const map = new Map(Object.entries(initial));
  return {
    getItem(key) {
      return map.has(key) ? map.get(key) : null;
    },
    setItem(key, value) {
      map.set(key, String(value));
    },
  };
}

test("orderedRoles sorts by saved rank and appends newly added members at the end", () => {
  const roles = [
    { id: "r1", name: "主控" },
    { id: "r2", name: "开发" },
    { id: "r3", name: "审查" },
    { id: "r4", name: "新成员" },
  ];

  assert.deepEqual(
    orderedRoles(roles, []).map((r) => r.id),
    ["r1", "r2", "r3", "r4"],
  );
  assert.deepEqual(
    orderedRoles(roles, ["r3", "missing-id", "r1", "r2", "r3"]).map((r) => r.id),
    ["r3", "r1", "r2", "r4"],
  );
});

test("moveRoleInOrder moves dragged role before or after target and ignores invalid moves", () => {
  const initial = ["r1", "r2", "r3", "r4"];
  assert.deepEqual(moveRoleInOrder(initial, "r1", "r3", true), ["r2", "r3", "r1", "r4"]);
  assert.deepEqual(moveRoleInOrder(initial, "r4", "r2", false), ["r1", "r4", "r2", "r3"]);
  assert.deepEqual(moveRoleInOrder(initial, "r2", "r2", true), initial);
  assert.deepEqual(moveRoleInOrder(initial, "r2", "unknown", false), initial);
});

test("loadRoleOrder and saveRoleOrder persist cleanly per project and ignore corrupt storage", () => {
  const storage = memoryStorage({ [ROLE_ORDER_KEY]: "{broken-json" });
  assert.deepEqual(loadRoleOrder("p1", storage), []);

  saveRoleOrder("p1", ["r2", "r1", "r2", ""], storage);
  saveRoleOrder("p2", ["a", "b"], storage);
  assert.deepEqual(loadRoleOrder("p1", storage), ["r2", "r1"]);
  assert.deepEqual(loadRoleOrder("p2", storage), ["a", "b"]);
  assert.deepEqual(loadRoleOrder("p3", storage), []);
});

test("findRoleDropTarget handles 2D grid rows, horizontal gap snapping, and out-of-bounds cancellation", () => {
  const gridCards = [
    { id: "r1", left: 20, top: 20, width: 200, height: 120 },
    { id: "r2", left: 230, top: 20, width: 200, height: 120 },
    { id: "r3", left: 20, top: 150, width: 200, height: 120 },
  ];
  assert.equal(resolveRoleDropAxis(gridCards), "x");

  // Hovering inside dragged card returns null (no move)
  assert.equal(findRoleDropTarget(gridCards, "r1", 100, 80), null);

  // Left half of r2 -> drop before r2; right half -> drop after r2
  assert.deepEqual(findRoleDropTarget(gridCards, "r1", 260, 80), {
    id: "r2",
    after: false,
    axis: "x",
  });
  assert.deepEqual(findRoleDropTarget(gridCards, "r1", 390, 80), {
    id: "r2",
    after: true,
    axis: "x",
  });

  // In the 10px gap closer to r2 (x=227) still resolves cleanly to r2 left edge
  assert.deepEqual(findRoleDropTarget(gridCards, "r1", 227, 80), {
    id: "r2",
    after: false,
    axis: "x",
  });

  // Dragging r3 up onto left half of r1 -> drop before r1
  assert.deepEqual(findRoleDropTarget(gridCards, "r3", 70, 80), {
    id: "r1",
    after: false,
    axis: "x",
  });

  // Dragging far away from the grid clears target
  assert.equal(findRoleDropTarget(gridCards, "r1", 120, 480), null);
});

test("findRoleDropTarget switches to vertical y-axis in single-column stacked layout", () => {
  const stackedCards = [
    { id: "r1", left: 16, top: 20, width: 280, height: 120 },
    { id: "r2", left: 16, top: 150, width: 280, height: 120 },
    { id: "r3", left: 16, top: 280, width: 280, height: 120 },
  ];
  assert.equal(resolveRoleDropAxis(stackedCards), "y");

  assert.deepEqual(findRoleDropTarget(stackedCards, "r1", 120, 175), {
    id: "r2",
    after: false,
    axis: "y",
  });
  assert.deepEqual(findRoleDropTarget(stackedCards, "r1", 120, 240), {
    id: "r2",
    after: true,
    axis: "y",
  });
  // Vertical gap closer to r3 (y=276)
  assert.deepEqual(findRoleDropTarget(stackedCards, "r1", 120, 276), {
    id: "r3",
    after: false,
    axis: "y",
  });
});
