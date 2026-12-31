import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fixture } from "./helpers/evidence-fixture.mjs";
import path from "node:path";
import { structuredAssertions, snapshotGodotCommand } from "../src/structured-assertions.mjs";
import { executionFacts } from "../src/evidence-facts.mjs";
import { redFailure, redFailureSignature, redReceiptValid } from "../src/red-evidence.mjs";
import { detectEnvironmentFailure } from "../src/environment-failure.mjs";

const source = "tests/check.py";
const base = {stage:"red", expectedExit:1, expectedOutput:"R1-old", assertionAdapter:"structured-v1",
  argv:["C:\\Python\\python.exe",source], inputs:[source]};
const receipt = {failureOutputSeen:true, exitCode:1, elapsedMs:123};
const tagged = (overrides = {}) => "LINGFLOW_ASSERTION " + JSON.stringify({
  caseId:"R1-old", expected:2, actual:1, source, line:42, status:"failed", ...overrides,
});

test("structured assertions require the declared source, a differing pair, matching marker and exact failed exit", () => {
  const line = tagged();
  assert.equal(redReceiptValid(base, receipt, line), true);
  assert.equal(redReceiptValid({...base, inputs:[]}, receipt, line), true);
  assert.equal(redReceiptValid({...base, argv:["node","outer.cjs"]}, receipt, line), true);
  assert.equal(redReceiptValid({...base, assertionAdapter:undefined}, receipt, line), false);
  assert.equal(redReceiptValid({...base, assertionAdapter:"future"}, receipt, line), false);
  assert.equal(redFailure({...base, stage:"green"}, line), false);
  assert.equal(redFailure({...base, failureOutput:"different"}, line), false);
  assert.equal(redFailure(base, tagged({actual:{a:1}, expected:{a:2}})), true);
  for (const variant of [
    {source:"other/check.py"}, {source:"../tests/check.py"}, {source:"C:\\outside\\tests\\check.py"},
    {line:0}, {line:1.5}, {line:"5"}, {caseId:""}, {status:"passed"}, {expected:undefined},
    {actual:undefined}, {actual:2}, {actual:{a:1,b:2},expected:{b:2,a:1}},
  ]) assert.equal(redFailure(base, tagged(variant)), false, JSON.stringify(variant));
  for (const output of [
    "stderr: R1-old", "AssertionError: R1-old", "R1-old\n" + tagged({caseId:"unrelated"}), "LINGFLOW_ASSERTION {AssertionError: R1-old}",
    "LINGFLOW_ASSERTION {}\n" + line, "no tests found\n" + line, "0 tests\n" + line,
    "FileNotFoundError: missing resource\n" + line, "ModuleNotFoundError: no module named foo\n" + line,
    "Error: Cannot find module...\n" + line,
  ]) assert.equal(redReceiptValid(base, receipt, output), false, output);
  for (const flags of [
    {exitCode:0}, {exitCode:2}, {failureOutputSeen:false}, {timedOut:true}, {signal:"SIGTERM"},
    {launchError:"spawn failed"}, {truncated:true}, {environmentFailure:true},
  ]) assert.equal(redReceiptValid(base, {...receipt,...flags}, line), false, JSON.stringify(flags));
});

test("structured replay binds the entire failed case and rejects changed assertions", () => {
  const line = tagged(), signature = redFailureSignature(line, base);
  assert.match(signature, /^[a-f0-9]{64}$/);
  const replay = {...receipt, redProofDiagnostics:{originalRedJobId:"prior",failureSignature:signature}};
  assert.equal(redReceiptValid(base, replay, line), true);
  for (const change of [{caseId:"R1-old-2"}, {actual:3}, {expected:4}, {line:43}])
    assert.equal(redReceiptValid(base, replay, tagged(change)), false);
  const framework = {...base, argv:["pytest",source]};
  assert.equal(executionFacts(framework, line).testCaseSeen, true);
  assert.equal(detectEnvironmentFailure(receipt, line, undefined, framework).environmentFailure, false);
});

test("Godot absolute paths bind to the isolated copy and Python wrappers require declared Godot sources",()=>{
  const root=path.resolve("example");
  const engine=path.resolve("Godot_v4.5.1-stable_win64.exe");
  const args=[engine,"--path",path.join(root,"game"),"--script",path.join(root,"game/tests/case.gd")];
  assert.deepEqual(snapshotGodotCommand(root,args),[engine,"--path","game","--script","res://tests/case.gd"]);
  assert.throws(()=>snapshotGodotCommand(root,[engine,"--path",path.dirname(root)]),/冻结/);
  const log="SCRIPT ERROR: Assertion failed: R1-old\n   at: _initialize (res://tests/case.gd:5)";
  const wrapped={...base,inputs:[source,"game/project.godot","game/tests/case.gd"]};
  assert.equal(redReceiptValid(wrapped,receipt,log),true);
  assert.equal(redReceiptValid({...wrapped,inputs:[source,"game/project.godot"]},receipt,log),false);
});

test("Godot requires an actual assertion with its own declared script location, never a generic error", () => {
  const check = {...base, argv:["C:\\Tools\\Godot_v4.5-stable_win64_console.exe","--headless",
    "--audio-driver","Dummy","--path","game","--script","res://tests/test.gd"], inputs:["game/tests/test.gd"]};
  const header = "SCRIPT ERROR: Assertion failed: R1-old";
  const site = "        at: _ready (res://tests/test.gd:42)";
  const log = header + "\n" + site;
  assert.equal(redReceiptValid(check, receipt, log), true);
  assert.equal(structuredAssertions(check, log, "R1-old").assertionMarkerSeen, true);
  assert.equal(structuredAssertions(check, log + " case", "R1-old").assertionMarkerSeen, undefined);
  assert.equal(structuredAssertions(check, log.replace("R1-old","R1-old case"), "R1-old").assertionMarkerSeen, false);
  assert.equal(structuredAssertions(base, tagged(), "R1-old").assertionMarkerSeen, true);
  assert.equal(structuredAssertions(base, tagged({caseId:"R1-old case"}), "R1-old").assertionMarkerSeen, false);
  assert.equal(structuredAssertions(base, tagged({caseId:"other",actual:"R1-old"}), "R1-old").assertionMarkerSeen, false);
  assert.equal(redReceiptValid(check, receipt, tagged({source:"game/tests/test.gd"})), true);
  assert.equal(redReceiptValid({...check, assertionAdapter:undefined}, receipt, log), false);
  assert.notEqual(redFailureSignature(log,check), redFailureSignature(log.replace("42","43"),check));
  for (const output of [
    header, "ERROR: R1-old\n" + site, "AssertionError: R1-old\n" + site,
    header + "\nunrelated\n" + site, log.replace("42","0"), log.replace("tests/test","tests/wrong"),
    "R1-old\n" + log.replace("R1-old","other"), "SCRIPT ERROR: Parse Error: broken\n" + log,
    "ERROR: Failed to load script res://other.gd\n" + log, "SCRIPT ERROR: Invalid access\n" + log,
  ]) assert.equal(redReceiptValid(check,receipt,output), false, output);
});

test("the platform stamps new red checks only and admits a real failed subprocess through the ordinary worker", async t => {
  const f = await fixture(t, "R1-old", {testMode:true});
  const checks = f.store.read().tasks[0].verification.checks;
  assert.equal(checks.find(x => x.stage === "red").assertionAdapter, "structured-v1");
  assert.ok(checks.filter(x => x.stage !== "red").every(x => !x.assertionAdapter));
  f.put(f.testFile, [
    "const actual = require('../implementation.cjs');",
    "if (actual !== 'new') {",
    "  console.error('LINGFLOW_ASSERTION ' + JSON.stringify({caseId:'R1-old',expected:'new',actual,source:'" + f.testFile + "',line:2,status:'failed'}));",
    "  process.exitCode = 1;",
    "}",
  ].join("\n"));
  const job = await f.run("red");
  assert.equal(job.state, "passed");
  assert.equal(redReceiptValid(job.check, job.receipt, readFileSync(job.output,"utf8")), true);
  f.put("implementation.cjs", "module.exports='new';");
  assert.equal((await f.run("green")).state, "passed");
});

test("targeted rework checks the exact new structured case against the rejected implementation", async t => {
  const f = await fixture(t, "old-case", {testMode:true, implementation:"module.exports={};", initialFiles:{"package.json":"{}"}});
  const {taskId} = f;
  const dimensions = Object.fromEntries(["requirements","implementation","system"].map(k =>
    [k, {state:"pass",evidence:"tested behavior",checkIds:["full"]}]));
  const report = () => f.call("Dev","report",{taskId, summary:"verified", dimensions});
  const first = [
    "const v=require('../implementation.cjs');",
    "function verify(caseId,actual,line){if(actual!==true){",
    "console.error('LINGFLOW_ASSERTION '+JSON.stringify({caseId,expected:true,actual:!!actual,line,source:'" + f.testFile + "',status:'failed'}));",
    "process.exitCode=1;}}",
    "verify('old-case',v.ready,5);",
  ].join("\n");
  f.put(f.testFile, first);
  assert.equal((await f.run("red")).state,"passed");
  f.put("implementation.cjs","module.exports={ready:true};");
  for (const stage of ["green","full"]) assert.equal((await f.run(stage)).state,"passed");
  const {candidate} = report();
  f.wf.heartbeat(f.roles.map(role=>({id:role.name,state:"idle",pending:0,jobs:0})));
  f.call("Review","inbox");
  f.call("Review","review",{taskId,candidate,verdict:"changes",findings:"missing regression",
    classification:"quality-failed",dimensions});
  f.call("Lead","rework",{taskId,reason:"Fix regression",evidence:["green","full"],
    repro:{redId:"red",greenId:"green",marker:"new-case"}});
  f.put(f.testFile, first+"\nverify('new-case',v.fixed,6);");
  f.put("implementation.cjs","module.exports={ready:true,fixed:true};");
  const red = await f.run("red");
  assert.equal(red.state,"passed",red.error);
  assert.equal(red.receipt.reworkProbe.state,"target-hit");
  for (const stage of ["green","full"]) assert.equal((await f.run(stage)).state,"passed");
  assert.equal(report().reworkCheck.state,"target-verified");
});
