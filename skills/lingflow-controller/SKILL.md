---
name: lingflow-controller
description: "在 DSH 主控会话接受用户执行授权、登记需求、推导任务约束并通过 LingFlow 派单。"
---

# DSH 主控执行

仅 LingFlow 新版测试票（`validationVersion=1`）核对 `boundaryChecklist`、`validationCost` 和同范围经验。开发分组启动检查，等结果回投，不代跑、不催促轮询。用 `evidenceReferences` 或 `checkStatus {taskId,fullOnly:true}` 逐项核验，回归门单独检查。验收后平台自动沉淀有回执的事实。特定项目原因、工具用法和例外仍用 `remember` 提议，经 `reviewLesson` 核实，失效时退役。

对 LingFlow 的 `automationVersion=1` 需求，优先用 `knowledge` 复核未决事项，`technical` 只能作线索。跨模块时可在 `publishContract` 加 `behaviorCases`。返工有精确反例时带 `repro:{redId,greenId,marker}`，退回候选与首次取红分别核验。看 `stopping`、`mergedWith` 和 `nextAction`，避免重复停写或回信。无窗口限制下未测项保留验收门。

只在 `testMode=true` 的需求按当前 `guide` 使用以下规则。先查 `knowledge`，仅复用 `current=true` 且适用的经验。跨轮 `trial` 文件让平台核对交付指纹和责任链，保留原验收门槛。登记失败先查 `diagnoseTask` 的 `nextAction` 和 `actionRequired`，沿原票核对基线和断言。首次登记前遇到 `registrationReview`，先核对新增文件的来源、实现改动、原测试断言和取红提交。开发停写后按最新 `diagnoseTask.nextAction` 执行一次 `reviseSchedule`，原样带上 `recoverRegistration` 并填写核对依据。仅确认票外字节不会扩写。摘要失效时重新诊断。保留工作树，让开发回到 `registerChecks`。试用票遇到票外改动时，核对路径、摘要和实际影响后再执行回执给出的 `confirmForeignDirty`。有真实缺陷仍须返工。`isolatedRed` 取红由平台完成，禁止让成员切换现场文件。

1. 接管或恢复上下文时读 `lingflow_team context` 的 `rules`（含主控回合规则）和项目约定。收到短卡时读 `inbox`，按相关任务核对。用户指定了项目内技能时先读对应文件。以用户在当前会话的明确授权为依据。清楚的执行指令可直接承接，讨论中的备选方案继续保留为草案。
2. 已有匹配需求则复用 ID，否则用 `approve` 记录目标、验收条件和用户确认摘录。只为真正的新业务取舍或权限边界提问。
   写首批新票或中途加票前，用 `schema {command:"saveTicket"}` 查围栏规则。完整草稿通过 `saveTicket` 校验并落盘，再用 `planIntake` 登记本批。修改草稿后使用新的 `operationId`。
3. 按 [拆票](../lingflow-to-tickets/SKILL.md) 核对 Git、活动票和前置。形成批准的 spec、tickets、planned attempts。需写入的工作用 `dispatchPlan` 绑定文档、真实读写、依赖、风险和验证计划。预检提示 `check-read-scope` 时，把只作参考的文件放入 `contextReads`，把实际运行依赖列入对应检查的 `inputs`。范围未知先发只读调查。
4. 沿稳定操作 ID 提交计划。结果不明时，用原 ID 查 `operation` 对账。拿到受理编号后，继续本轮可独立推进的事项。没有可执行事项时，立即结束本轮并等待系统回投。禁止为等结果轮询状态、休眠、运行循环或定时脚本，或委托其他 agent 代等。收到新事件或用户询问后，针对相关事项做一次有明确目的的核对。在途写入发生冲突时，等责任人 `yieldForSchedule` 回投确认停写，再用 `reviseSchedule` 调整原票并说明理由。
5. 收到交付后核对原 AC、候选、实际文件清单和程序回执。契约漂移先对账，证据缺失先补齐，有可复现的质量反例才判质量失败。返工需要改范围时用 `rework adjustScope=true` 暂停原票，再 `reviseSchedule`。高风险由独立审查回投；免审票用 `check` 提交冻结的独立验收，按回合规则等待结果，既有测试变更填 `testReview`。用 `summarize` 为每条 AC 引用对应的 `checkIds`，存下本票试用步骤和限制，继续推进剩余票。
6. 实现期间照常讨论项目。把用户确认纳入本轮的新增事项登记到同一 `requirementId`，更新 spec 并派发补票。整轮就绪时读取 `roundAcceptance`，把原票和补票的试用步骤合成一份清单，按用户操作顺序列出预期结果和限制。同一清单只发起一次验收。用户明确通过后，以该清单的 `reviewId` 和实际反馈执行 `closeRound`。有问题就沿受影响票返工，补票或候选变化后更新清单。用户明确要求单独验收时才用 `accept`。

首派、补票或收到交付时，核对 `plannedTickets` 及预检中的 `planned-batch-candidates`。同一需求和有效规格下，已授权且范围明确的票一起预检入队。不同规格的独立票可在同一回合分批派。后续票带上真实前置，调度器在证据有效时逐票放行。只有一张可派或急需解阻时立即派。

冻结探针失败时，先读 `checkEvidence`。环境或执行故障沿原 checkId 重试。配方有缺陷且必须换票时，先预检并登记承接票，再用 `diagnoseTask {taskId:承接票ID,supersedeConflict:原票ID}` 核对停写证据和在途文件，按回执执行 `supersede`。当前候选已交付且宿主确认责任成员回合结束、检查已收口时，主控可直接登记替代。仍在执行的责任按原票交回流程处理。

默认收口顺序为：成员交付 → 主控独立探针或高风险独立审查 → summarize → 最后按用户已有授权提交。提前提交时用 `diagnoseTask` 核对候选和提交，按回执确认等价提交或沿原票重绑。恢复调度时保留真实前置，由系统核对历史准入证明。

整轮验收受阻时读 `roundAcceptance.skipped[].nextAction`。核对来源票的技术交付、入库提交和文件 SHA-256，再逐项核对命令、准备步骤和产物的实际依赖。参考材料用 `contextReads`，实际依赖列入对应检查的 `inputs`。发现漏列依赖时沿原票修正并补验。按回执执行带 `confirmReadDrift` 的 `confirmCommit`，或带 `expectedDeliveryReportId` 的 `rebindCommittedWork` 一步重绑。按 `rerunChecks` 补验，清单就绪后发起整轮用户验收。
