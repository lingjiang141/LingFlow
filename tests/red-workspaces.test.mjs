import assert from "node:assert/strict";
import { mkdirSync, readFileSync, symlinkSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { prepareRedSnapshot } from "../src/red-snapshot.mjs";
import { fixture } from "./helpers/evidence-fixture.mjs";

const testFile = "apps/web/feature.test.cjs";
const server = "apps/server", scoring = "packages/scoring";
const packageFile = name => JSON.stringify({
  name, version: "1.0.0", main: "dist/index.js", scripts: { build: "node -e \"process.exit(2)\"" },
});

async function workspace(t) {
  const f = await fixture(t, "AssertionError", {
    testOnly: true, testFile, reads: ["apps/server/src/route.ts"],
    initialFiles: {
      ".gitignore": "node_modules/\ndist/\n",
      "package.json": JSON.stringify({ private: true, workspaces: ["apps/*", "packages/*"] }),
      "apps/web/package.json": JSON.stringify({ name: "@sample/web" }),
      "apps/web/src/feature.js": "export const visible = false;",
      "apps/server/package.json": packageFile("@sample/server"),
      "apps/server/src/route.ts": "import {score} from '@sample/scoring/rules';",
      "packages/scoring/package.json": packageFile("@sample/scoring"),
    },
    checks: ["red", "green", "full"].map(stage => ({
      stage, id: stage, argv: ["node", testFile], inputs: [testFile, "apps/web/src/feature.js"], covers: ["AC1"],
      ...(stage === "red" && { expectedOutput: "AssertionError", redMode: "auto-revert" }),
    })),
  });
  const modules = path.join(f.root, "node_modules", "@sample");
  mkdirSync(modules, { recursive: true });
  for (const dir of [server, scoring]) {
    symlinkSync(path.join(f.root, dir), path.join(modules, path.basename(dir)), process.platform === "win32" ? "junction" : "dir");
    f.put(dir + "/dist/index.js", "local-only");
  }
  return f;
}

test("a web source assertion reaches red without building unrelated linked workspaces or moving dist", async t => {
  const f = await workspace(t);
  f.put(testFile, [
    "// import '@sample/server';",
    "const sample = \"import { route } from '@sample/server'\";",
    "const source = require('node:fs').readFileSync('apps/web/src/feature.js', 'utf8');",
    "require('node:assert/strict').match(source, /visible = true/);",
  ].join("\n"));
  const red = await f.run("red");
  assert.equal(red.state, "passed", red.error);
  assert.equal(red.receipt.redProofDiagnostics.verdict, "valid");
  assert.deepEqual(red.receipt.preparation.steps, []);
  assert.equal(readFileSync(path.join(f.root, server, "dist/index.js"), "utf8"), "local-only");
});

test("isolated builds follow actual package imports and honor explicit dependency outputs", async t => {
  const f = await workspace(t);
  f.put(testFile, "const server = require('@sample/server');");
  const task = f.store.read().tasks[0];
  const plan = (preSteps = []) => {
    const check = { ...task.verification.checks[0], preSteps };
    const snapshot = prepareRedSnapshot({ root: f.root, check, rawPaths: [testFile], files: [...task.writes, ...task.reads],
      redSnapshot: { head: task.baseline.head, writes: task.writes, sources: task.baseline.sources } }, Date.now() + 30000);
    try { return snapshot.workspaceBuilds.map(step => step.argv.at(-1)); }
    finally { snapshot.cleanup(); }
  };
  assert.deepEqual(plan(), ["@sample/scoring", "@sample/server"]);
  const explicit = { argv: ["node", "compile-scoring.cjs"], outputs: [scoring + "/dist"], timeoutMs: 5000 };
  assert.deepEqual(plan([explicit]), ["compile-scoring.cjs", "@sample/server"]);
  const red = await f.run("red");
  assert.equal(red.state, "failed");
  assert.equal(red.receipt.redProofDiagnostics.verdict, "preparation-failed");
  assert.equal(red.receipt.classification, "environment-failed");
  assert.equal(red.receipt.redProofDiagnostics.failedWorkspace, "@sample/scoring");
  assert.match(red.hint, /sharedInputs.*preSteps/);
  assert.ok(!red.redEvidenceValid);
});
