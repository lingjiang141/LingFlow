import { verifyPromotedInputs } from "./shared-inputs.mjs";
import { overlaps, scopePaths, sharedInputBytes } from "./files.mjs";
import { projectImplementationBaseline } from "./quality.mjs";
import { assertRedDeliveryScope, captureRedDelivery } from "./red-delivery-snapshot.mjs";
import { assertScopeGrant } from "./scope-policy.mjs";
import { assertStoppedTask } from "./task-scope.mjs";
import { deliveryLookup } from "./verified-deliveries.mjs";

// Older controllers yield and then pass just the newly dirty paths as
// ownedDirty. Preserve verified earlier handoffs, but never treat the
// controller's declaration itself as evidence of the observed bytes.
export function scheduleDelivery(workflow, state, task, root, git, { target, added, dirty, owned }) {
  const basis = task.redBaseline ?? task.baseline;
  if (task.testMode !== true || !task.scopePolicy || task.state !== "paused" || task.candidate ||
      task.pausedFrom || task.readOnly || basis.replay || !git.indexClean || git.branch !== task.baseline.branch ||
      git.head !== task.baseline.head || git.head !== (basis.sourcesHead ?? basis.head) ||
      !dirty.length || overlaps(added, task.writes) ||
      dirty.some(file => !added.includes(file) || !owned.includes(file) || Object.hasOwn(task.baseline.confirmedForeignDirty ?? {}, file)) ||
      added.some(file => !dirty.includes(file) && !git.tracked.has(file.toLowerCase()))) return;
  const earlier = task.deliveryInputs ?? [];
  const previous = task.ownedDirty ?? [];
  if (owned.some(file => !previous.includes(file) && !dirty.includes(file)) ||
      previous.some(file => !owned.includes(file) && !earlier.some(pin => pin.file === file))) return;
  try { assertScopeGrant(root, task, { writes: added }); }
  catch (error) {
    if (error.verificationCode === "contract-invalid") return;
    throw error;
  }
  const ledger = deliveryLookup(state, task, git);
  const receipts = dirty.map(ledger.lookup);
  if (receipts.some(pin => !pin)) return;
  assertStoppedTask(state, task);
  // Verify the old read pins before the promotion removes them from reads.
  workflow.verifyScope(state, task, undefined, false, git);
  verifyPromotedInputs(task, receipts);
  const deliveries = captureRedDelivery(workflow.store, root, target, receipts);
  const projected = projectImplementationBaseline(root, task, target.writes, { ...basis, deliveries }, dirty);
  if (!projected) return;
  const deliveryInputs = [...earlier, ...receipts];
  assertRedDeliveryScope({ ...target, deliveryInputs, redBaseline: projected });
  for (const receipt of receipts) sharedInputBytes(root, receipt);
  return { projected, deliveryInputs, ownedDirty: scopePaths([...previous, ...owned]) };
}
