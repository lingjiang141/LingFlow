---
name: lingflow-implement
description: "在 LingFlow 开发会话实施原票、执行必要检查并提交实际报告。"
---

# 原票实施

仅 LingFlow 新版测试票（`validationVersion=1`）按 `boundaryChecklist` 准备断言。昂贵配方可先用 `schema {command:"registerChecks",taskId,checks}` 看 `validationCost`，保留全部检查。登记后先写测试，按 `nextAction` 提交 `check {taskId,checkId,sequence:true}` 启动红组。红组通过再实施，候选准备好后同样启动绿组，后台依次完成 green、full 和 regression。收到 `waitForNotice` 或执行中状态就停写并结束回合等通知，禁止休眠轮询及在外部重复执行冻结命令。实现已改时补红由平台隔离，禁止切换或覆盖工作树。失败先读 `checkEvidence`。按 `evidenceReferences.byAcceptance` 选用对应的有效证据，核对 `missingDeveloperCheckIds` 为空。

对 LingFlow 的 `automationVersion=1` 票，先核对 `intervention`。停写时保留文件并收口进程，再 `ackTaskIntervention`。重复归属问题按 `mergedWith` 和 `nextAction` 等待或续跑。返工补反例，保留首次取红。自定义断言可输出 `LINGFLOW_ASSERTION`。有 `behaviorCases` 时按契约让 full 打印 `LINGFLOW_CASE` 及真实输入、实际结果。后台限制拦截的项保留未测。

只在 `testMode=true` 且回执提供对应能力时，先看 `scopeGuide.registration` 中的检查输入、预批资源和独立探针，先登记检查再写测试。登记失败先按 `diagnoseTask` 的恢复操作处理。测试票首次登记前保持只读。预授权内已有文件也须先纳入 `writes`。按 `evidenceProgress.nextAction` 登记范围和检查，检查登记成功后再改测试。`isolatedRed` 只说明取红方式。`writeBlocked` 时保持停写，登记阶段继续办登记，红检查在途才等待。交回调度收到 `controllerNotified` 后等原票回投，同一调度问题不再提问。交付前按 `checkStatus {taskId,fullOnly:true}` 返回的 `byAcceptance` 选择可用 `checkIds`，红检查和回归检查不能代替验收证据。

1. 用 `inbox` 接回原票及 `evidencePlan`，通过 `inspect` 核对 AC、读写范围和风险。查看 Git 工作区及项目约定。先按各 AC 准备实际测试数据和断言，缺必要输入时沿原票 `question`。
2. 实施票保持原实现。若 `evidencePlan` 要求 `registerChecks`，先登记实际检查。用 `check` 取真实红证据再做实现。每次检查结束，按 `inbox` 或 `checkStatus {jobId}` 的 `evidenceProgress.nextAction` 续接。长检查可结束回合等回投。只读票输出调查或消息结果。
3. 核对需求正确性、实现一致性和直接系统影响。使用 `checkEvidence` 引用真实作业结果。发现写入冲突时停止写入，`yieldForSchedule` 交回原票，等主控修订后续接。
4. 成功交付前用 `checkStatus {taskId,fullOnly:true}` 确认 `fullPassed`，缺项按原 ID 补跑。以 `report` 提交三维证据及限制，每维写明结论并引用真实 `checkIds`，确认 `stored`。契约漂移沿原票请主控对账，实测反例记录复现。普通进度用 `progress`，超时用原 `operationId` 对账。
