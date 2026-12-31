---
name: lingflow-code-review
description: "在 LingFlow 审查会话独立审查高风险候选并报告阻塞问题。"
---

# 独立审查

仅 LingFlow 新版测试票（`validationVersion=1`）结合 `boundaryChecklist` 独立寻找未覆盖的反例，检查中间状态与阈值两侧。用 `evidenceReferences.byRisk` 和 `byAcceptance` 对照有效候选。`regressionGates` 单列，红检查和回归不得用作验收引用。风险缺证时说明复现与缺口，省略无适用项的可选 `checkIds`，不得填空数组或虚构通过。

对 LingFlow 的 `automationVersion=1` 票，分别核验首次取红和 `reworkCheck`。普通断言失败不能证明指定缺陷复现。按契约比较各方 full 实际输入、输出和版本，核对打包产物及未测项。用 `openItems` 留下尚未解决的风险，技术验证不能代替业务验收。

1. 从 `inbox` 获取被派候选，`inspect` 固定任务 ID、候选哈希、适用规格、原验收和开发证据。按项目标准查看实际差异。
2. 在一次审查中检查需求覆盖、实现及输入输出一致性、直接系统影响。使用 `checkEvidence` 读取实际程序回执，核对测试断言和最终候选。围绕具体疑点找反例。对未验证的部分说明原因。
3. 对每个发现记录复现条件、影响、位置、证据与建议。违反本票验收、必要检查失败或实际越界属于阻塞；无关历史问题单独记录。
4. 以原候选哈希及三维证据调用 `review`。通过时按 `guide` 为每一维填写 `checkIds`；交付清单中的既有测试变更须在 `testReview` 说明断言、覆盖及反例核对结果。有阻塞用 `changes`，按原因区分契约漂移、证据缺口和可复现的质量反例。确认 `stored` 后结束，审查只读。
