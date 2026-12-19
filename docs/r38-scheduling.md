# R38 调度阻塞与恢复

同一工作树里连续改同一文件时，保留真实的 `after` 依赖。先用 `diagnoseTask` 区分前票交付被后继票接手、补票需要临时写入和成员仍在运行这三种情况。下文的 A、B、C 均为示例票，验收步骤应在隔离项目中执行。

## 1 · P0 平台缺陷 · 后继改动使前票失效

`verified` 绑定前票当时的候选和检查回执。同轮测试票按顺序接手文件时，LingFlow 核对原交付、各次交接、检查输出以及最新交付的原始 SHA-256。后继正在写入时可见 `waiting-successor`，交付链完整时原票仍为 `trial`，诊断为 `verified-history`，后票可沿原依赖准入。

后继票需要修改、暂停或等待汇总时，原票诊断会指向该后继票。恢复已撤下的读取时可改绑到核实过的较新交付。一直有效的读取仍固定原版本。基线变化、交接断裂、检查失效或文件被额外编辑时，主控须核对来源。历史验证只解决技术前置，`accepted` 和整轮验收仍须按实际交付核对。

**验收**　A、B 依次改同一文件，各自完成检查、独立核对和 `summarize`，中间不提交。C 保留对 A 的 `verified` 依赖，检查 `deliveryChain` 指向 B。另改一个字节后再派新票，旧回执应无法证明当前版本。

实现见 `src/verified-deliveries.mjs` 的 `historicalDelivery`、`deliveryLookup`，`src/workflow.mjs` 的 `dependencyProof`、`diagnoseTask` 及 `src/shared-inputs.mjs` 的 `supplementalSharedInputs`。

## 2 · P0 设计缺口 · 暂停票与补票互等

`yieldForSchedule` 后原票仍持有范围。A 需要 B 先补接口时，A 须已停写并进入 `paused`，B 须为同轮测试模式下尚未开工的 `queued` 实施票。主控核实两边成员空闲、检查收口、没有依赖环后调用 `suspendReads {taskId: A, forTaskId: B, reason}`。

只有 B 可以写入指定的冲突读文件。A 保留写集、资源和原依赖。B 进入 `trial` 或 `accepted` 后，调度器核对变化文件的交付字节，自动将 A 重新排队，受影响的检查须重跑。交接失败时 A 保持暂停。主控核对原因后在原命令加 `retry:true`，允许撤销时可用 `cancel:true` 保持 A 暂停。`releaseSchedule` 仍表示永久退出。

**验收**　令 A 读、B 写同一文件，另派 C 尝试写该文件。让出后仅 B 可先行。B 汇总后验证 A 恢复，未涉及变化文件的红检查继续有效。若 B 依赖 A，申请应被拒绝。

实现见 `src/read-suspension.mjs` 的 `suspendReads`、`resumeSuspendedReads` 和 `suspensionDiagnosis`。

## 3 · P1 设计缺口 · 扩写回归测试与确认归属

测试票须有冻结的 `scopePolicy`。对已修改或未跟踪文件，自动承接需要可核证的最近交付、同一分支和提交、干净暂存区、无在途占用，并且当前字节完全一致。跨轮承接只认已验收的来源。仅有旧写集或文件名不足以确认归属。超范围、来源不明或字节变化时，保留现场交主控确认。

冻结检查前，开发用 `registerScope` 补齐缺少的实现和 `testWrites`。文件已齐时直接 `registerChecks`。冻结后需调整预授权内已有的回归测试时，先收口作业，再用 `registerScope {taskId, regressionWrites: ["tests/list.test.ts"], reason}`。文件加入 `writes`、`verification.testWrites` 和完整检查的输入。原红检查只执行特定用例且能证明输入未变时可保留回执。按 `invalidatedChecks` 和 `rerunRed` 补验，并确认完整检查命令实际会执行该文件。

主控需要决定方案时，开发用 `question.scopeRequest` 列出文件，主控在 `answer.approveScope` 选定批准路径。平台重新核验并自动登记，普通文字不会扩权。已经按旧流程停写的票，若仅扩写且主控显式确认 `ownedDirty`，平台会核对预授权、原共享输入和前票交付，保留原先已核实的承接文件。取红时自动使用交付副本和当前用例，无需切换现场或另填取红模式。

若只需确认票外改动归属，主控用 `confirmForeignDirty`。若本票要修改来源不明的现有改动，先停写、核对授权及字节，再用 `reviseSchedule` 指定完整 `writes` 和已确认的 `ownedDirty`。无法自动证明原取红版本时，按诊断核对 `realignRedBaseline` 所需的提交。

**验收**　先交付一份未提交的实现，再由后票接手。核对 `deliveryInputs` 的来源和哈希，隔离取红使用所承接的版本。登记一份已有回归测试，确认 `full` 的 `inputs` 纳入文件，原红检查的输入列表不变。另将一份前票交付的文件手动改动后申请扩写，应被拒绝。

实现见 `src/scope-grants.mjs` 的 `admissionHandoff`、`prepareScopeGrant`、`extendRegisteredScope`，`src/check-receipts.mjs` 的 `matchesRedReceipt` 和 `src/red-delivery-snapshot.mjs` 的 `captureRedDelivery`、`readRedDelivery`。

## 4 · P1 规划遗漏与设计缺口 · 刷新接口缺字段

测试轮预检在 `warnings` 中以 `interface-fields-unchecked` 提示未核对的提供票和消费票。多人共用同一路由文件时优先采用明确前置。按实际交互核实提示，系统不会代填业务字段或新增票。

主控在 `planIntake` 后、派单前用 `publishContract` 的可选 `fieldChecks` 声明 `provides` 和每张消费票的 `requires`。按 HTTP 方法、路径、可选场景 `scenario` 分开比对，字段路径区分大小写。已采用字段预检的契约修订时要重传完整声明。预检只覆盖明确声明的字段，集成票仍须实际联调。

**验收**　提供票仅在提交响应中返回失败项，消费票要求刷新查询返回 `rows[].retryable`。发布应指出缺失字段并保留旧版本和回执。补齐同一查询场景的字段后再发布。参数示例见 `schema {command: "publishContract"}`。

实现见 `src/project-knowledge.mjs` 的 `publish`、`checkResponseFields`。

## 5 · P1 平台缺陷 · 后台作业触发失联告警

心跳过期 15 秒仍会阻止派发。最近有后台作业或运行中检查，且宿主未明确报告会话消失时，巡检允许心跳间隔达到 90 秒才告警。会话从宿主名单消失时仍用 15 秒。重连后过期的离线告警作废。

**验收**　模拟成员运行一个后台作业，心跳中断 16 秒应显示 `waiting-heartbeat`，持续 90 秒告警一次。重连后仍有作业时，`diagnoseTask` 显示 `session-waiting`，`unblock` 返回 `waiting`。有可查的检查则给出 `checkStatus`，纯宿主等待时 `nextAction` 为空。普通回合仍在运行导致恢复预演失败时保留 `blocked`，不再建议执行失败的 `resumeTask`。

实现见 `src/patrol.mjs` 的 `inspectRole`、`src/recovery.mjs` 的 `sessionWait` 和 `src/workflow.mjs` 的 `memberStall`、`recoveryPlan`。

## 6 · P2 解析缺陷与用法 · 补票登记

前置行有明确票号时，完整括号内的说明不建立依赖。仅有括号列表或括号未闭合时保留原解析。测试轮次可用 `planIntake` 重扫目录，同轮、同路径、摘要一致且未暂存的已派发票列入 `skippedDispatched`。原票变更须用 `inspectPlan` 核对。派发仍需主控显式确认授权，缺少 `scopePolicy` 时按 `repair.nextAction` 调用 `schema`，核对 `allow` 和 `deny` 后再预检。

**验收**　补票写 `- 前置：T-01（为 T-02 补接口）`，与已派发的原票一起登记。确认新增票只依赖 T-01，重复登记不复制原票。改动原票后重扫应被拒绝。

实现见 `src/hive-plan.mjs` 的 `prerequisiteKeys` 和 `src/dispatch-plan.mjs` 的 `planIntake`、`freezePlan`。

## 旧项目与快照

无需批量改库。开关只决定下次 `approve` 的模式，旧需求的补票跟随原需求。普通模式继续保留暂停锁和手工授权，巡检与前置行解析修正通用。已有 `scheduleVersion`、`scheduleHistory` 和快照原样读取，暂停票恢复调度时递增版本并追加历史。新交接按需记录 `deliveryInputs`，临时让出记录 `readSuspension`。

旧票缺少交接记录时，需核对交付清单、明确承接的归属和准入顺序。开工后追加的文件可从主控调票前的票外指纹核实。取红重新对齐导致原始指纹丢失时，还需有已核实的前置回执，或存在前票汇总后、后票准入前主控对具体文件的承接记录。这两种记录仅证明替换获准。不会从说明文字猜测归属，也不会把旧实现的换行归一化指纹当作原始字节哈希。冻结测试清单保存的原始 SHA-256 可补足旧报告缺少的测试文件哈希。

新增的取红副本按内容哈希保存在项目外的 LingFlow 私有数据目录 `red-deliveries`。备份或迁移时需一并保留。旧版本缺少可信记录、副本缺失或哈希不符时，按诊断由主控核对原基线，不能用当前工作树补造历史证据。
