---
name: lingflow-to-tickets
description: "将批准的业务目标拆成独立可验收的 LingFlow 任务，并绑定实际调度约束。"
---

# 拆票与调度

仅 LingFlow 新版测试票（`validationVersion=1`）在 `saveTicket` 和 `previewPlan` 核对 `boundaryChecklist`、`validationCost` 与匹配的经验。写明整文件回归依据和检查资源。按真实覆盖登记具名浏览器用例及完整检查，明确生产构建输入与产物。成本提示仅供排程，禁止为省时删减断言、回归、风险门槛或独立审查。

对 LingFlow 的 `automationVersion=1` 票，跨模块可用 `publishContract.behaviorCases` 为各方约定同一输入和结果，在提供、消费及联调票绑定真实 full。类似入口耗时仅供参考。核对 `headlessPolicy`、前置步骤和打包交付，获准的外部文件用 full 的 `externalArtifacts` 登记。保持垂直切片、独立探针与完整回归。

测试轮沿用原有的垂直切片。预授权只限定能申请的范围。票面说明 `writes` 外的现有文件也要先登记，首个 `registerChecks` 成功前保持只读。浏览器测试列明具名用例、验证理由和对应 AC。已知入口且具体范围需开发确认时，主控在 `scopePolicy` 圈定最小模块，搭配 `developerChecks:true`，冻结真实验收、关键输入、独立探针和 `checkResources`。上轮 `trial` 中已有交付证明的文件由平台核对能否承接。保留真实的 `verified` 或 `accepted` 前置，文件承接不会替代用户验收。登记失败先查 `diagnoseTask`，检查或归属问题优先在原票处理。

1. 从有效基线、适用差异和用户批准的本轮目标出发。一票对应一项能单独演示的行为与验收边界。共享写集、相同验收时机的碎改优先合并。沿项目已有规划目录保存文件；没有既有位置时用 `.lingflow/planning/`。
2. 查相关实现、项目规则、Git 工作区和活动票。写集覆盖会改动的源码、测试和配置，读集覆盖改变会使实现或验证失效的关键输入。对共用的端口、数据库或环境使用同一资源名。只在测试时占用的资源写入每条相关检查的 `checks[].resources`，实施全程独占才填票级 `resources`。开发接票后定配方时，用 `lingflow-contract.checkResources` 预批检查专用资源。范围不确定时先只读调查。纯调查、消息类责任设 `readOnly=true`、`writes=[]`。
3. 依赖只记录真正需要的上游结果及理由。为每张票取稳定 `key`。用 `after` 引用计划内票或已存在的任务。技术前置用 `verified`。仅用户明确要求验收某张票后才能继续时用 `accepted`。独立票省略前置。用 `scopePreview` 对照活动票查看冲突，读集带上检查输入。调度器按实际冲突排队。现场冲突由责任人停写后交回原票，主控更新调度。
4. 根据影响定风险。权限、数据完整性、迁移或跨模块公共契约变化通常为高风险；受控行为变化按影响定中风险；范围明确的局部改动、纯消息通常为低风险。高风险需独立审查。无审查者时等候。
5. 写新实施票或中途加票前，用 `schema {command:"saveTicket"}` 读取当前围栏约束。结合 [预定实施路线](../lingflow-to-planned-attempts/SKILL.md) 把 AC、边界和检查写进内存草稿。用 `saveTicket {requirementId,file,markdown}` 加稳定 `operationId` 校验并保存每张新票。若返回 `invalid`，按 `violations` 修正草稿，内容变更后使用新 `operationId`。
6. 本批票面均返回 `saved` 后用 `planIntake` 登记。派发前以 `schema {command:"dispatchPlan",...}` 或 `previewPlan` 核对人选、前置与资源，再用 `dispatchPlan`。按 [主控回合规则](../lingflow-controller/SKILL.md) 继续独立事项，其余等待系统回投。

在同一个票面 Markdown 的对应工单下维护机读约束。每张实施票用一个 JSON 围栏：

```lingflow-contract
{"ticket":"R35-01","requiredWrites":["src/service.ts"],"requiredTestWrites":["test/service.api.test.ts"],"requiredAcceptance":["AC-1","AC-2"]}
```

`requiredWrites` 和 `requiredTestWrites` 只填本票必须修改的路径；只读取的文件留在 `reads` 或检查 `inputs`。对每个必改测试，在派发参数的 `writes`、`verification.testWrites` 和至少一项完整检查的 `inputs` 中核对相应路径。所有必验 AC 都须出现在 `verification.acceptance` 并关联完整检查。启用机读约束的票面中，每张派发的实施票都要有匹配的块。先用 `previewPlan` 验证同一份参数，再派发。
