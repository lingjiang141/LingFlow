import { requiredArguments, textLengthLimit } from './command-arguments.mjs';
import { requiresRiskReview } from './review-contract.mjs';

const reads = new Set(['guide','list','governance','context','inbox','messages','operation','schema','inspect','diagnoseTask','describeDrift','deliveryEvidence','checkEvidence','checkStatus','inspectPlan','roundAcceptance','scopePreview','previewPlan','cacheDiagnostics','buildCache','knowledge']);
export const writeCommands = Object.keys(requiredArguments).filter(name => !reads.has(name));
export function operationIdIssue(command, id, { force = false } = {}) {
  if (!force && !writeCommands.includes(command)) return null;
  const missing = id == null || typeof id === 'string' && !id.trim();
  if (!missing && typeof id === 'string' && id.length <= 160) return null;
  return { error: missing ? 'missing-argument' : 'invalid-argument', command, path: 'operationId',
    ...(missing && { missing: ['operationId'] }), acceptedShape: '字符串，同一内容重试必须沿用同一 id', maxLength: 160,
    example: command === 'summarize' ? summarizeExample : {command,operationId:'<stable-operation-id>',args:Object.fromEntries((requiredArguments[command]??[]).map(field=>[field,'<'+field+'>']))},
    remedy: '为这次写操作填写非空 operationId（不超过160字符）；相同 command/args 重试沿用原 id，内容改变时使用新 id。' };
}
export function summaryRequirements(task) {
  const implementation = Boolean(task.verification);
  const dimensions = implementation && task.risk !== "high";
  const report = task.reports?.findLast(row => row.revision === task.revision && row.candidate === task.candidate);
  return { candidate: implementation, acceptance: implementation, limits: implementation, dimensions,
    testReview: dimensions && Boolean((report?.manifest?.testChanges ?? task.verification.testWrites)?.length),
    riskNote: requiresRiskReview(task) };
}

function summarizeSignature(task) {
  const fields = {
    candidate: { type: 'string', requiredWhen: '实施票，取当前已交付候选' },
    acceptance: { type: 'array', requiredWhen: '实施票，逐项覆盖本票冻结的验收条款', each: { id: '<AC-id>', evidence: '实际核对结果', checkIds: ['<check-id>'] } },
    limits: { type: 'string', minLength: 1, maxLength: textLengthLimit, nonWhitespace: true, requiredWhen: '所有实施票' },
    testReview: { type: 'string', minLength: 1, maxLength: 16000, requiredWhen: '非高风险实施票且报告中有既有测试改动；旧报告按冻结 testWrites 核对' },
    riskNote: { type: 'string', minLength: 1, maxLength: 8000, requiredWhen: '采用冻结风险条目契约的高风险票' },
    dimensions: { requiredWhen: '低、中风险实施票；高风险由独立审查者核对三维', keys: ['requirements', 'implementation', 'system'],
      each: { state: 'pass | issues | unverified', note: '核对开发报告的独立说明', checkIds: ['<check-id>'] } },
  };
  const example = structuredClone(summarizeExample);
  if (task) {
    example.args.taskId = task.id;
    const decision = example.args.decision;
    decision.candidate = task.candidate ?? '<candidate>';
    if (task.verification) {
      const checks = task.verification.checks.filter(check => ['full', 'independent', 'controller'].includes(check.stage));
      decision.acceptance = task.verification.acceptance.map(ac => ({ id: ac.id, evidence: '填写实际核对结果',
        checkIds: checks.filter(check => check.covers.includes(ac.id)).map(check => check.id) }));
      for (const item of Object.values(decision.dimensions)) item.checkIds = checks.filter(check => check.stage === 'full').map(check => check.id);
    }
    for (const [name, required] of Object.entries(summaryRequirements(task))) {
      fields[name].required = required;
      if (!required) delete decision[name];
    }
    if (!Object.keys(decision).length) delete example.args.decision;
  }
  return { fields: Object.fromEntries(Object.entries(fields).map(([name, value]) => ['decision.' + name, value])), example,
    ...(task && { taskId: task.id, risk: task.risk }), optional: { taskId: '按原票的风险等级与交付报告生成必填字段和示例' } };
}

export function commandSignature(command, task) {
  if (!Object.hasOwn(requiredArguments, command)) throw Error('未知命令：' + command);
  const signature = { command, required: Object.hasOwn(requiredArguments, command) ? requiredArguments[command] : [], operationId: { required: writeCommands.includes(command), type: 'string', maxLength: 160,
    retry: '同一内容重试必须沿用同一 id' } };
  if (command === 'summarize') Object.assign(signature, summarizeSignature(task));
  if (command === 'review') signature.optional = { recheckCandidate: '仅原审查者在主控修订探针后核对同一候选的契约异议',
    leadCheckRevisionId: '复核时从 diagnoseTask 或修订回执复制当前探针修订记录编号',
    riskAssessment: [{ id: '<risk-id>',
    verdict: 'covered | not_covered | unverifiable', evidence: '实际核对证据', checkIds: ['<check-id>'] }] };
  if (command === 'confirmForeignDirty') Object.assign(signature, {
    fields: {
      confirmForeignDirty: { '<path>': { taskId: '<peerTaskId> | null', sha256: '<hex>' } },
      confirmByOwnership: { '<path>': { taskId: '<peerTaskId>' } },
      byTask: { '<peerTaskId>': true },
    },
    requiresAny: ['confirmForeignDirty', 'confirmByOwnership', 'byTask'],
    missingPath: '同一个 confirmForeignDirty 路径也可填 {taskId:null,deleted:true}。程序核对旧基线、缺失状态、Git 跟踪、冻结范围及在途写入责任。',
    receipt: '逐文件返回 confirmed 和 rejected。至少一项成功时保存确认结果；全部拒绝时返回 contract-invalid。',
  });
  if (command === 'inspect') Object.assign(signature, { default: 'summary', maxBytes: 190000,
    sections: ['full','acceptance','baseline.other','checkJobs','reports','reviews','scheduleHistory','events'], paging: { offset: 0, limit: '1–200' } });
  if (command === 'diagnoseTask') signature.optional = { supersedeConflict: '主控确认无法顺序执行时填写冲突原票 ID' };
  if (command === 'describeDrift') signature.optional = { partitionPeerTaskId: '主控只读核对已验收票的暂存 hunk，填写已停写的另一张票 ID' };
  if (command === 'checkStatus') Object.assign(signature, { default: 'compact', detail: ['compact','full'], paging: { offset: 0, limit: '1–200' },
    fullOnly: '带 taskId 和 fullOnly:true 仅核对当前票所有 full 回执是否有效',
    receiptFields: ['exitCode','failureOutputSeen','testCountSeen','environmentFailure','elapsedMs'] });
  if (command === "unblock") Object.assign(signature, { role: "controller",
    outcomes: ["applied", "confirmation-required", "blocked"], fields: ["chosen", "result", "remainingBlockers", "nextAction"] });
  if (command === "accept") Object.assign(signature, { roles: ["ui", "controller"], state: "trial",
    evidence: "当前候选的实际用户试用结论", records: ["acceptedBy", "candidate", "at"] });
  if (command === "rebindCommittedWork") Object.assign(signature, { role: "controller", gitWrites: false,
    optional: {
      expectedDeliveryReportId: "诊断给出的当前交付报告 ID，核实后一步交回原票并重绑",
      confirmReadDrift: "按 diagnoseTask 确认已提交的别票交付版本，形如 {相对路径: 原始字节 SHA-256}",
      confirmOwnedDirty: "写集内未提交文件的路径与 SHA-256",
      confirmReadPromotion: "从准入读集扩入写集的路径数组",
      confirmRecordedBaseline: "已入库冻结规划记录的路径与 SHA-256",
    },
    preconditions: ["已暂停或待重准入且无候选，或可核实别票只读变更的未验收独立交付", "同分支快进", "按诊断精确确认变更", "无冲突写入或未完成检查"],
  });
  if (command === "roundAcceptance") Object.assign(signature, { roles: ["ui", "controller"], readOnly: true,
    outcomes: ["in_progress", "ready", "blocked", "accepted", "empty", "unavailable"],
    fields: ["pending", "skipped", "steps", "drifted", "reviewId", "checkedSteps", "unverified"],
    timeout: ["phaseDetail", "activeTicket", "checkedTickets", "totalTickets", "scannedFiles"],
    skipped: ["taskId", "ticketKey", "cause", "detail", "reason", "nextAction"] });
  if (command === "closeRound") Object.assign(signature, { roles: ["ui", "controller"],
    scope: "requirementId（兼容 planId 定位其所属需求），含本轮历次派发与补票",
    reviewId: "用户试用的 roundAcceptance 清单标识", evidence: "用户对整轮最终版本的实际试用结论",
    optional: { confirmDrift: "清单存在漂移票时须显式为 true，并用 reason 记录漂移成因", projectId: "可核对所属项目" },
    outcomes: ["accepted", "blocked"], gitWrites: false });
  if (command === "question") signature.optional = { blocking: "布尔值，默认 false，作用域由提问者的角色决定" };
  if (command === "answer") signature.optional = { resume: "布尔值，默认 true，安全时恢复暂停中的原开发责任" };
  if (command === "message") signature.optional = { roleId: "主控直达的同项目角色", replyTo: "本人收到且可核实发件人的消息或通知 ID",
    taskId: "限定在成员当前的原票责任和调度版本内投递", supersedesMessageId: "用本条消息取代本人发给同一成员的旧消息" };
  if (command === "dropPendingInput") Object.assign(signature, { role: "controller",
    fields: { expectedQueueFingerprint: "复制 redeliver.dropAction 中已核对误投的队列指纹" },
    receipt: "先回 pending，宿主对账后从 list.roles[].lastInputDrop 查取消结果及输入 ID" });
  if (command === "report") signature.optional = { specVersion: "派发或当前 spec 版本，例如 v2" };
  if (["question","report"].includes(command)) signature.optional.approvalRequest =
    "须本人在宿主确认时，责任开发在 blocking:true 或 outcome:blocked 中附 {operation,scope,reason,effects?}。effects 仅限游戏副作用 window、viewport、input、fps。仅登记待办。";
  if (command==="progress") signature.optional={approvalUpdate:
    "原执行会话按当前 approval.id 回报 {id,state}。continuing 表示本人确认后已按宿主流程接续，failed 表示失败，denied 表示拒绝。不授予权限。"};
  if(command==='confirmCommit')Object.assign(signature,{role:'controller',gitWrites:false,
    optional:{partition:{peerTaskId:'已停写的另一张票 ID',proof:'describeDrift 的分区证明'},
      confirmReadDrift:'复制诊断提供的文件路径与 SHA-256。确认未列入对应 inputs 的变更只供参考；rerunChecks 列出仍需重验的检查。'},
    preconditions:['已交付候选','提交与候选输入指纹完全等价','原检查仍有效','无未完成检查','冻结分支与祖先关系有效','paths 精确匹配提交重叠范围'],
    preserves:['candidate','reports','checkJobs','dependencies','dependencyReceipts','state']});
  if(command==='cacheDiagnostics')Object.assign(signature,{window:'last24h',readOnly:true,
    fields:['deliveries','averagePromptBytes','contextFullCount','toolsReinstallCount','toolsVersion']});
  if(command==='governance')Object.assign(signature,{readOnly:true,limit:{default:50,min:1,max:50},optional:['projectId','limit'],
    kinds:['released-work-committed','in-flight-work-committed'],attribution:'仅按文件范围与票生命周期识别风险，不根据 Git 作者名断言提交者身份'});
  if(command==='rework')Object.assign(signature,{optional:{evidence:'本票冻结的非 independent/controller 检查 id 数组',repro:'新版票可指定 {redId,greenId,marker}。使用同一测试入口和本次反例独有的标记，交付时强制核对退回候选的失败和修复候选的通过。'},effect:'回投原 developerId；逐条附上次回执分类与原因，通过有效检查后移除对应待办'});
  if(command==='reconcileCheck')Object.assign(signature,{roles:['ui','controller'],preconditions:['作业 state=uncertain','主控只能对账本项目','evidence 说明旧作业已退出且资源可安全复用的实际依据'],
    effect:'标记 interrupted，保留旧回执和证据；controller 路径记录 reconciledBy/reconciledById，不将 uncertain 转为 passed，也不修改冻结 checks'});
  return signature;
}
export const summarizeExample = {
  command: 'summarize', operationId: 'summarize-<unique-id>', args: { taskId: '<taskId>', instructions: '按已批准验收条款试用',
    decision: { candidate: '<candidate>', acceptance: [{ id: '<AC-id>', evidence: '填写实际核对结果', checkIds: ['<full-check-id>'] }],
      limits: '填写实际剩余限制', riskNote: '填写冻结风险条目及独立审查结论', testReview: '填写实际测试差异、保留的断言和回归结果',
      dimensions: Object.fromEntries(['requirements', 'implementation', 'system'].map(name =>
        [name, { state: 'pass', note: '填写该维实际对照的报告内容、候选差异和核对结果', checkIds: ['<full-check-id>'] }])) } },
};
export const writeSignatures = writeCommands.map(command => `${command}：operationId 必填；args 必填字段 ${requiredArguments[command].join('、') || '无'}。`).join('\n');

export function testReviewEvidence(task, review, { command = 'review', path = 'testReview' } = {}) {
  const report = task.reports.findLast(entry => entry.revision === task.revision && entry.candidate === task.candidate);
  const files = report?.manifest?.testChanges ?? task.verification.testWrites;
  const triggerPath = report?.manifest?.testChanges !== undefined ? 'report.manifest.testChanges' : 'verification.testWrites';
  if (!files.length) return;
  if (typeof review === 'string' && review.trim() && review.length <= 16000)
    return { files, evidence: review.trim(), candidate: task.candidate };
  const missing = review === undefined || review === null || typeof review === 'string' && !review.trim();
  const expected = { type: 'string', minLength: 1, maxLength: 16000, nonWhitespace: true };
  const remedy = `在 ${path} 填写非空字符串（≤16000字符），核对测试差异是否削弱断言及实际回归结果；示例文字须替换为真实证据。`;
  const example = structuredClone(summarizeExample.args);
  example.taskId = task.id; example.decision.candidate = task.candidate;
  example.decision.acceptance = (task.verification.acceptance ?? []).map(ac => ({ id: ac.id,
    evidence: '填写实际核对结果', checkIds: task.verification.checks.filter(check =>
      ['full', 'independent', 'controller'].includes(check.stage) && check.covers.includes(ac.id)).map(check => check.id) }));
  const issue = { error: missing ? 'missing-argument' : 'invalid-argument-type', command, path, expected,
    code: missing ? 'evidence-missing' : 'contract-invalid', acceptedShape: '非空字符串，≤16000字符',
    ...(missing ? { missing: [path] } : { received: Array.isArray(review) ? 'array' : typeof review }),
    message: `${path} 必须是非空字符串、≤16000字符；${triggerPath} 非空：${files.join(', ')}`,
    trigger: { path: triggerPath, files }, requiredWhen: `${triggerPath} 非空（本次文件：${files.join(', ')}）`, remedy,
    example: command === 'summarize' ? example : { taskId: task.id, candidate: task.candidate, testReview: example.decision.testReview },
    violations: [{ path, message: '既有测试断言变更需要独立核对说明', expected, remedy }] };
  throw Object.assign(Error(issue.message), { argumentIssue: issue, verificationCode: missing ? 'evidence-missing' : 'contract-invalid', violations: issue.violations });
}
