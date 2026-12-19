import { browserCheckArgv, browserStageRules } from "./verification-policy.mjs";

export const checkShape = {
  id: "focused", stage: "green", argv: ["node", "verify.cjs"], inputs: ["test/example.test.cjs"], covers: ["AC-1"],
};
export const riskItemShape = {
  id: "RISK-1", reason: "修改共享权限入口", impact: "有权限之外的访问可能被放行",
  coveredBy: ["AC-1"], verifiedBy: ["full"],
};
export const planSchema = {
  required: ["requirementId", "sources", "tickets"],
  requirementId: "requirement ID created by approve",
  sources: { required: ["spec", "attempts"], oneOf: ["tickets", "ticketsDir"],
    spec: "spec.md", tickets: "tickets.md | string[]", ticketsDir: "issues", attempts: "planned-attempts.md" },
  tickets: [{
    required: ["key", "developerId"],
    key: "R35-01", developerId: "assigned developer ID",
    assignmentReason: "可选，说明有空闲开发时仍保留集中分配的原因",
    title: "from-ticket or explicit title", description: "from-ticket or explicit instructions",
    brief: "optional objective", boundaries: "optional constraints", stopConditions: "optional stop conditions",
    risk: "low | medium | high", riskItems: [riskItemShape], riskReason: "optional legacy reason", readOnly: false, developerChecks: false,
    writes: "from-ticket | string[]", reads: "from-ticket | string[]", contextReads: [],
    resources: [], ownedDirty: [], after: [{ ticket: "R35-00", stage: "verified | accepted" }],
    verification: {
      acceptance: [{ id: "AC-1", text: "Observable criterion" }], testWrites: ["test/example.test.cjs"],
      browserE2E: [{ file: "e2e/example.spec.ts", title: "literal title", reason: "why a real browser is needed", covers: ["AC-1"] }],
      checks: [{ ...checkShape, resources: [], timeoutMs: 15000, expectedExit: 0, expectedOutput: "红检查必须提供真实失败标记。其他检查静默成功时可省略或填空串", redMode: "红检查可选 auto-revert",
        failureOutput: "optional assertion marker", deriveRed: false, redExpectedExit: 1, redExpectedOutput: "optional real red marker" }],
    },
  }],
  optionalTicketRootAlias: "browserE2E -> verification.browserE2E",
  developerChecks: "lingflow-contract 可声明 developerChecks:true，使用 checkResources 预批检查专用资源。责任开发在原实现未变时用 registerChecks 将资源绑定到实际使用的检查。",
  resourceScopes: "票级 resources 在实施期间独占。仅运行检查时使用的端口、数据库等，写到每项实际使用它的 checks[].resources。红绿配对的资源一致。",
  materialize: { command: "schema", args: { command: "dispatchPlan", requirementId: "approved requirement ID",
    spec: "spec.md", ticketsDir: "issues", attempts: "planned-attempts.md" },
    oneOf: ["ticketsDir（本轮新票目录）", "tickets（本轮具体票面路径数组）"],
    optional: ["developerIds（按票号指定成员）"], result: "state=valid 时原样提交 args；票面 checks 由服务读取，不必在参数中重复" },
  ticketChecks: { fence: "lingflow-checks", fields: ["ticket", "checks", "browserE2E"],
    precedence: "显式 verification 优先；其余从票面契约、AC 正文与检查围栏读取，仍执行完整校验" },
  batches: [{ key: "release", tickets: ["R35-01","R35-02"], argv: ["node","verify.cjs","batch"],
    inputs: ["verify.cjs"], covers: [{ ticket: "R35-01", acceptance: ["AC-1"] },{ ticket: "R35-02", acceptance: ["AC-1"] }] }],
  stages: ["red", "green", "full", "regression", "independent", "controller"],
  redGreenKey: ["argv (ordered)", "inputs (normalized set)", "covers (set)", "preSteps", "requiredArtifacts", "resources"],
  browserChecks: {
    stages: browserStageRules,
    argvNormalization: "stringify and trim CLI arguments; canonicalize equivalent regex escapes without decoding JSON twice",
    diagnostics: "argv, inputs and covers are validated separately; argv mismatch prints complete received and expected argv",
    committedTests: "testWrites may equal baseline contents; red and green use the same frozen tests, with only implementation changing",
    testWrites: "must remain within writes; declaration permits test edits but does not require them",
  },
  independentTimeoutMs: 60000,
  controllerBoundary: {stages:['independent','controller'],execution:'check only; no business edits, e2e, build, red/green/full/regression',
    isolation:'argv and runner entry point must differ from developer checks; no full inputs+covers replica or child-process/shell wrapper',
    evidenceRecovery:'rework {taskId,reason,evidence:[checkId]} to original developerId'},
  preparation: { requiredArtifacts: ["apps/web/dist"], preSteps: [{argv:["npm","run","build"],outputs:["apps/web/dist"],timeoutMs:120000}],
    warning:'有 preSteps 且总 timeoutMs < 300000 时提示构建前置可能占满预算；不自动延长或改写冻结检查',
    rule: "显式冻结构建命令；outputs 不得覆盖 writes/inputs，inputs 须包含构建配置及源码；先构建后检查，总时限不扩大，回执记录日志与产物 hash" },
};

export const ticketAuthoringSchema = {
  role: "controller",
  file: ".lingflow/planning/issues/R35-01.md（项目相对的新 Markdown 路径）",
  markdown: "完整草稿，含一个票号 H1、## 需求与 AC、## riskAssessment 和机读围栏",
  contract: { ticket: "R35-01", requiredWrites: ["src/example.ts"], requiredTestWrites: ["e2e/example.spec.ts"],
    requiredAcceptance: ["AC-1"] },
  optionalContractFields: { developerChecks: "布尔值。为 true 时由开发接票后、动实现前登记真实检查",
    checkResources: ["port:4174", "sqlite:e2e-temp-db"],
    riskItems: [riskItemShape] },
  ticketChecks: planSchema.ticketChecks,
  rules: {
    resources: planSchema.resourceScopes,
    redGreen: { match: planSchema.redGreenKey, red: "原实现须取得实际断言失败，填写退出码及失败标记" },
    full: "所有 AC 须由 full 覆盖，必改测试须纳入 full 的 inputs。每条 browserE2E 至少绑定一项开发 full 检查",
    browser: { binding: "文件与完整字面标题须唯一匹配，inputs 含浏览器文件，covers 覆盖该用例的 AC",
      argv: browserCheckArgv({ file: "e2e/example.spec.ts", title: "R35-01 exercises the visible behavior" }) },
    regression: "covers=[]。Playwright argv 只列已冻结的整文件选择器，省略 --grep",
    probes: { ...planSchema.controllerBoundary, risk: "低、中风险票需 independent。高风险走独立审查，适用短探针 stage=controller",
      maxTimeoutMs: planSchema.independentTimeoutMs },
  },
  result: "草稿语义通过后才原样保存。state=invalid 时按 violations 修正草稿，修改内容后用新 operationId。派发前另核对人选、前置、资源及已批准规划。",
};

export function violation(path, message, expected, remedy, replacement) {
  return { path, message, expected, remedy,
    repair: replacement ?? { path, value: null, requiresInput: true } };
}

export function invalidPlan(violations, warnings = []) {
  const message = violations.map((item) => item.path + "：" + item.message).join("；");
  return Object.assign(Error(message), { verificationCode: "contract-invalid", violations, warnings });
}

export function unknownFields(value, keys, prefix, warnings) {
  if (!value || typeof value !== "object") return;
  for (const key of Object.keys(value).filter((key) => !keys.includes(key)))
    warnings.push({ path: prefix + "." + key, message: "未知字段，不参与冻结契约" });
}
