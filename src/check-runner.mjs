import { spawn } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const worker = fileURLToPath(new URL("./check-worker.mjs", import.meta.url));
function read(file) {
  return existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : null;
}

function alive(pid) {
  if (!Number.isSafeInteger(pid) || pid < 1) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error.code !== "ESRCH";
  }
}

export function startCheckRunner(workflow, dataDir) {
  const directory = path.resolve(dataDir, "checks");
  const running = new Map();
  const consumedResults = new Map();
  let active = new Map(), timer;
  const rootFor = (id) => path.join(directory, id);
  function launch(job) {
    const root = rootFor(job.id);
    mkdirSync(root, { recursive: true });
    const electron = !!process.versions.electron;
    // LINGFLOW_TEST_DATA_ROOT is visible to the child. Keep the expected
    // behavior only on the workflow's own job, outside the worker request.
    const { behaviorCases, ...request } = job;
    writeFileSync(
      path.join(root, "request.json"),
      JSON.stringify({ ...request, electron }),
      { flag: "wx" },
    );
    const env = { ...process.env };
    if (electron) env.ELECTRON_RUN_AS_NODE = "1";
    const child = spawn(process.execPath, [worker, root], {
      env,
      detached: true,
      windowsHide: true,
      stdio: "ignore",
    });
    running.set(job.id, child);
    child.once("error", () => running.delete(job.id));
    child.once("exit", () => running.delete(job.id));
    child.unref();
  }

  function poll() {
    timer = undefined;
    try {
      for (const id of active.keys()) {
        const job = active.get(id);
        if (!job) continue;
        const root = rootFor(job.id);
        try {
          if (job.state === "queued") {
            const claim = workflow.claimCheck(job.id);
            if (claim) launch(claim);
            continue;
          }
          const file = path.join(root, "result.json");
          if (existsSync(file)) {
            const result = readFileSync(file, "utf8");
            if (consumedResults.get(id) !== result) {
              workflow.finishCheck(id, JSON.parse(result), path.join(root, "output.txt"));
              if (active.has(id)) consumedResults.set(id, result);
            }
            continue;
          }
          if (job.state === "uncertain") continue;
          const owner = read(path.join(root, "running.json"));
          const elapsed = Date.now() - job.startedAt;
          const aliveEnough = elapsed <= job.check.timeoutMs + 30000 && (running.has(id) || (owner && alive(owner.pid)));
          if (!aliveEnough && elapsed > 10000) workflow.finishCheck(id, { uncertain: true }, null);
        } catch (error) {
          // Missing or unreadable receipts never authorize another execution.
          if (active.get(id)?.state === "launching" && Date.now() - (job.startedAt ?? Date.now()) > 10000)
            workflow.finishCheck(id, { uncertain: true, launchError: error.message }, null);
        }
      }
    } finally {
      if (active.size && !timer) timer = setTimeout(poll, 350).unref();
    }
  }
  const unsubscribe = workflow.observeActiveChecks(jobs => {
    const immediately = !active.size || jobs.some(job => job.state === "queued" && active.get(job.id)?.state !== "queued");
    active = new Map(jobs.map(job => [job.id, job]));
    for (const id of consumedResults.keys()) if (!active.has(id)) consumedResults.delete(id);
    if (immediately || !active.size) {
      clearTimeout(timer);
      timer = undefined;
    }
    if (active.size && !timer) timer = setTimeout(poll, immediately ? 0 : 350).unref();
  });
  return () => {
    unsubscribe();
    clearTimeout(timer);
  };
}
