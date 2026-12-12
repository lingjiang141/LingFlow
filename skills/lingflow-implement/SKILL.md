---
name: lingflow-implement
description: "在 LingFlow 开发会话实施原票、执行必要检查并提交实际报告。"
---

# 原票实施

1. 用 `inbox` 接回原票及 `evidencePlan`，通过 `inspect` 核对 AC、读写范围和风险。查看 Git 工作区及项目约定。先按各 AC 准备实际测试数据和断言，缺必要输入时沿原票 `question`。
2. 实施票保持原实现。若 `evidencePlan` 要求 `registerChecks`，先登记实际检查。用 `check` 取真实红证据再做实现。每次检查结束，按 `inbox` 或 `checkStatus {jobId}` 的 `evidenceProgress.nextAction` 续接。长检查可结束回合等回投。只读票输出调查或消息结果。
3. 核对需求正确性、实现一致性和直接系统影响。使用 `checkEvidence` 引用真实作业结果。发现写入冲突时停止写入，`yieldForSchedule` 交回原票，等主控修订后续接。
4. 成功交付前用 `checkStatus {taskId,fullOnly:true}` 确认 `fullPassed`，缺项按原 ID 补跑。以 `report` 提交三维证据及限制，每维写明结论并引用真实 `checkIds`，确认 `stored`。契约漂移沿原票请主控对账，实测反例记录复现。普通进度用 `progress`，超时用原 `operationId` 对账。
