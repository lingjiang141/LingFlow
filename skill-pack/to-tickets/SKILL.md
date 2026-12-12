---
name: to-tickets
description: "LingFlow: 将批准的业务目标拆成独立可验收的 LingFlow 任务，并绑定实际调度约束。"
disable-model-invocation: true
---

# 拆票与调度

1. 从有效基线、适用差异和用户批准的本轮目标出发。一票对应一项能单独演示的行为与验收边界。共享写集、相同验收时机的碎改优先合并。沿项目已有规划目录保存文件；没有既有位置时用 `.lingflow/planning/`。
2. 核对实际写集、关键读集和检查输入。只有执行检查时占用的端口、数据库等资源写入各相关检查的 `checks[].resources`。实施全程独占的资源才写入票级 `resources`。路径、复现或检查入口不明确时，请成员定向只读定位并回报建议，由主控裁决范围和风险。纯调查、消息类责任设 `readOnly=true`、`writes=[]`。
3. 为每张票取稳定 `key`，用 `after` 引用确需等待的上游票并说明理由。技术前置用 `verified`，仅用户明确要求先验收时用 `accepted`。省略 `after` 时沿用票面前置，显式 `after:[]` 表示不采用票面前置。用 `scopePreview` 核对活动票，独立票可以并行，实际读写和资源冲突交由调度器处理。
4. 根据影响定风险。权限、数据完整性、迁移或跨模块公共契约变化通常为高风险；受控行为变化按影响定中风险；范围明确的局部改动、纯消息通常为低风险。高风险需独立审查。无审查者时等候。
5. 首批新票和中途加票都先由主控用 `schema {command:"saveTicket"}` 查询围栏规则。用[本轮跨票协调](../to-planned-attempts/SKILL.md)记录协调事项。逐票用 `saveTicket {requirementId,file,markdown}` 携带稳定的 `operationId` 校验完整草稿并保存。若返回 `invalid`，按 `violations` 修正，内容变化后换新 `operationId`。
6. 本批都返回 `saved` 后用 `planIntake` 登记。用 `schema {command:"dispatchPlan",requirementId,spec,ticketsDir,attempts}` 生成参数并预检。同一目录有已派票时，改传 `tickets:[本轮票面路径]`。显式 `developerIds` 优先。返回 `valid` 后核对人选、前置和资源警告，改过参数须用 `previewPlan` 复核。通过后在用户授权范围内用 `dispatchPlan` 提交 `args`。

每张新实施票用 `# 票 R39-01：标题` 标识；在 `## 需求与 AC` 中写可观察行为及 `**AC-1**` 等稳定编号，在 `## 依赖与归属` 声明真实读集、前置及共享资源，在 `## riskAssessment` 写等级与理由。正文保留行为和验收，票面必写 `lingflow-contract`：

```lingflow-contract
{"ticket":"R39-01","requiredWrites":["src/service.ts"],"requiredTestWrites":["test/service.api.test.ts"],"requiredAcceptance":["AC-1"]}
```

`requiredWrites` 和 `requiredTestWrites` 只填必改路径；只读文件写进读集或检查 `inputs`。先写 `lingflow-checks` 时，JSON 对象含 `ticket`、完整 `checks` 和 `browserE2E`（无浏览器用例填 `[]`）。每条检查写实际 `id`、`stage`、JSON `argv` 数组、`inputs`、`covers` 和 `timeoutMs`，按需要加 `preSteps` 等冻结字段。红绿用同一命令、输入和 AC；红记录真实预期非零退出与行为断言标记，不能把启动、依赖或空跑失败当红。`full` 覆盖全部 AC、纳入每个必改测试。免审票由主控冻结低负载独立探针。

需要开发读实现才能确定检查时，在 `lingflow-contract` 填 `"developerChecks":true`，用 `checkResources` 预批检查专用资源。派发先冻结 AC、范围和资源。高风险票可省略 `lingflow-checks`，有主控探针时只在该围栏声明探针。责任开发接票后用 `registerChecks` 冻结实际检查。

浏览器 `browserE2E` 填 `file`、完整字面 `title`、`reason` 和 `covers`。具名检查的 `argv` 必须精确绑定这些值，例如 `["node","node_modules/@playwright/test/cli.js","test","(?:^|[/\\\\])e2e[/\\\\]paper\\.spec\\.ts$","--grep","(?:^|\\s)R39-01 导入后立即可用$"]`（JSON 中的反斜杠不可少；替换为本票真实文件与完整标题）。整文件回归用 `regression`，`covers:[]`。预检失败有 `repair` 时核对后替换到其 `path`；`requiresInput` 表示须补充现场事实，不照抄形状示例。
