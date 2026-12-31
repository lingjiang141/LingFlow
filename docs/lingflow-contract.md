# LingFlow 派发契约与 Hive 规划兼容

`lingflow_team` 的 `schema {"command":"dispatchPlan"}` 返回字段示例。`previewPlan` 使用与 `dispatchPlan` 同一组规则；通过时返回 `state:"valid"`、`violations:[]`、`warnings` 和归并后的范围及检查。无效时预检返回 `state:"invalid"`，每条违规含 `path`、`message`、`expected`、`remedy`。正式派发遇到违规会拒绝，原票和投递队列保持不变。

主控写首批实施票或中途加票前，先用 `schema {command:"saveTicket"}` 读取当前围栏规则，再用 `saveTicket {requirementId,file,markdown}` 提交完整草稿并带稳定 `operationId`。服务用正式围栏校验器检查新票，只有通过后才原样保存到新 Markdown 路径。`planIntake` 的 `validationScope:"structure"` 表示计划登记的检查范围。派发前继续检查已批准规划、人选、前置和资源。

中途加票时，如果项目没有固定的规划目录，建议把新增票面和增量规格放在 `.lingflow/planning/` 下。原票在核对工作树时会识别该目录中的 Markdown、JSON 和 YAML 规划材料。落在原票读写范围、检查输入或必需产物内的文件仍须校验。普通目录下新增的未提交文件可能触发原票的归属检查。遇到“未归属的改动”时，先用 `diagnoseTask` 核对具体路径和责任。

## 派发、恢复与验收

- `after` 只声明确需等待的 `verified` 或 `accepted` 门槛。已入库的代码依赖记录 SHA 并声明真实 `reads`。仅检查时占用的端口、数据库和环境写进各相关检查的 `checks[].resources`，全程独占的资源写进票级 `resources`。预检会提示已经核实入库的前置，原依赖门继续生效。
- 同分支的安全快进可以更新审计基线。准入时明确承接的脏文件仍属于本票冻结写集。与冻结范围无交集、已提交且工作树干净的票外旧脏文件可以自动出列，审计为 `baseline-other-pruned`。冻结路径暂存、非快进和未知归属继续拦截。
- 开发检查回执复用要核对冻结配方、同内容输入、产物和完整日志。red 及 regression 不得用作 AC 验收证据。独立探针按相同规则复用。显式要求重跑或口径切换会单独标记对应旧回执失效。
- `diagnoseTask` 在状态副本上执行建议的恢复命令，回传实际阻碍。主控可调用 `unblock {taskId,reason}` 执行可自动完成的一步。提交归属核对须按回执单独确认。
- 主控收件箱保留普通检查状态。它们不会单独唤醒主控，也不会提前启动常规报告的合并计时。主控持续空闲时，从第一条待处理的常规报告起默认等待 25 秒，到期后在符合投递条件的心跳中合并提醒。派单、提问、答复和定向消息无需等待这个窗口。主控回合期间积累的待办可在确认回合结束后直接投递。
- 普通提问和定向消息用 `question` 和 `message`。显式 `blocking:true` 只拦该角色的阶段。主控答复后可沿原票恢复，`resume:false` 可保留暂停。试用期间只推送真实的新责任或定向沟通。唤醒未读分别等候 120、240、480 秒。达到上限后，工具可用且原会话确认空闲时自动续接一次。主控可执行 `rearmWake {roleId,reason}`，成员面板也提供「恢复未读投递」。原通知可继续从原会话的 `inbox` 读取。
- 试用仍以用户结论为准。工作台和主控可以用 `accept {taskId,evidence}` 记录真实试用结果，回执保存验收角色、候选及时间。规划版本变化写入交付与汇总回执，原票沿用派发时的 AC。

新实施票使用 `candidateScope:2`。候选指纹覆盖冻结的 `writes` 和 `testWrites`，成功交付时保存完整路径快照。`reads` 和检查输入继续参与各自检查的有效性核对。其他票提交共享检查输入时，`diagnoseTask` 会指出需要重跑的检查。旧票保留原指纹口径和现有历史。

后续提交覆盖已验证票的写集时，如果原分支历史能完整重建原交付，且写集工作树与当前提交一致，主控仍可核对原交付并记录用户验收。`diagnoseTask` 显示 `historicalCommit`，证据查询和验收回执显示 `deliveryCommit`。差异取自该提交，历史检查回执对应原交付时的输入。缺少等价提交、回执失效或写集有未提交变化时，须先处理诊断给出的阻碍。

## 测试模式

工作台开关按项目保存，缺省为关。只有用户工作台能切换。主控用 `approve` 登记需求时确定本轮模式。`list.requirements` 中 `testMode: true` 表示测试轮，缺省沿用默认规则。开关不改旧需求、已有票、分组、在途检查、角色或提示词配置。关闭后原测试轮仍可继续派发、补票和验收。该模式直接作用于项目工作区，文件登记由 LingFlow 协调，不能阻止外部程序直接写磁盘。

### 按需登记文件

1. 沿用 spec 与垂直切片。主控写明 AC、已知实现入口、关键读集、依赖、共享资源和原风险策略要求的探针或审查。小修复可以继续填写原固定读写集。
2. 对不容易一次找齐文件的票，主控可在 `lingflow-contract` 加 `"scopePolicy":{"allow":["src/exams","tests/exams"],"deny":["src/exams/auth.ts"]}`。也可以一次调用 `setScopeModule` 保存本项目模块，参数为 `{requirementId,name,allow,deny}`，同名更新带 `expectedVersion`。后续票用 `"scopePolicy":{"module":"考试"}` 引用。用 `knowledge` 查模块版本。模块目录不独占，授权快照随票冻结，以后修改模块不影响原票。
3. 仍须指定至少一个具体写入入口。若由开发定位测试文件，票面填 `developerChecks: true`，可以先填 `requiredTestWrites: []`。用 `saveTicket`、`planIntake` 保存和登记，再用 `schema` 生成 `dispatchPlan` 参数，核对解析后的授权和探针再派发。
4. 开发读 `inbox` 的本票 `scopeGuide` 和 `evidenceProgress`。测试文件已在写集且下一步是 `registerChecks` 时直接登记检查，无需空登记。若 `scopePending` 为真或有文件要补，保持原文件不动，只读定位后调用 `registerScope`。只填新增路径，`testWrites` 自动并入写集。例如

   ```json
   {"taskId":"<原票ID>","reason":"定位到列表过滤函数与回归测试","writes":["src/exams/visible.ts"],"reads":["tests/exams/rows.ts"],"testWrites":["tests/exams/list.test.ts"]}
   ```

5. `applied` 后用 `registerChecks` 登记真实的红、绿和完整检查，再开始测试与实现。检查冻结后，先收口在途作业，再用 `writes` 申请追加实现文件，或用 `regressionWrites` 追加已有回归测试。预授权内干净已跟踪的文件，以及可由已核实交付证明当前字节的未提交文件，可自动承接。授权外、受保护路径、链接、归属不明或必须改变检查口径时，按原票请主控处理。`waiting` 时尚未授权，收到占用变化通知后用新 `operationId` 重试。新增回归测试会加入完整检查的输入，开发须确认命令确实执行这些测试。
6. 同轮顺序修改同一文件时保留真实前置。遇到 `verified-history` 可继续使用已核实的交付链。补票需先写入暂停票读取的文件时，主控可用 `suspendReads` 仅向该补票临时让出读取。详见[调度阻塞与恢复](r38-scheduling.md)。

### 首次登记前的合并恢复

测试模式下，开发先看 `inbox.evidenceProgress.nextAction`。登记前保持只读，`writes` 外的现有文件同样需要申请。登记阶段的 `writeBlocked` 禁止编辑，仍可执行登记或诊断。`isolatedRed` 只说明怎么取红。登记成功后再写测试，收到有效红证据后才改实现。

开发已经提前改动时，`diagnoseTask` 可同时列出新增写入、实现变化、需要复核的测试以及待补的浏览器声明。冻结检查的请求同时校验提交的检查参数。开发按回执停写并 `yieldForSchedule`，收到 `controllerNotified` 后无需再为同一调度问题提问。独立的业务问题仍用 `question`。同版本未读暂停和阻塞提问可以共用一条提醒，原问题仍需答复。

主控核对停写后的 `registrationReview`，包括文件来源、内容摘要、测试断言以及尚未实现本票行为的提交。仅在确认所列改动都属于本票后，使用最新诊断提供的参数并填写实际依据。

```json
{"taskId":"<原票ID>","recoverRegistration":"<最新诊断的摘要>","reason":"<文件归属、断言覆盖及原提交的核对依据>"}
```

一次 `reviseSchedule` 同时确认归属、补齐写集、刷新登记基线并隔离取红。核对范围内的文件内容或调度版本变化会使旧确认失效。预授权外文件、他人占用、无法证明的快照等情况继续按普通诊断处理。`confirmForeignDirty` 只保留票外字节。若此前已经确认，开发申请扩写时按回执在交回调度时带上 `registrationWrites`。仅本次明确请求且仍能核对原字节的无主文件进入恢复提案。恢复后仍由原开发登记检查，必须取得真实红绿证据并通过原审查和验收。

### 在答复中批准文件

测试轮中，预授权内无需裁决的新增文件由责任开发直接申请。需要主控选方案时，可在 `question` 带上本阶段所需的具体路径。仅在文字提到本票已声明且能唯一定位的只读文件时，系统也可提示候选。主控在 `inbox.scopeGuide.active` 查看待处理问题，核对 `scopeCheck` 预检信息，若决定采纳可在 `approvalAction` 中填写答复并选择实际批准的文件。以下两段分别是冻结检查后开发的问题和主控的答复参数。

```json
{"taskId":"<原票ID>","text":"提交后需要同步刷新列表，是否一起调整页面和旧断言？","scopeRequest":{"writes":["src/exams/view.ts"],"regressionWrites":["tests/exams/old.test.ts"]}}
```

```json
{"taskId":"<原票ID>","questionId":"<问题ID>","text":"同步刷新并更新旧断言。","approveScope":{"writes":["src/exams/view.ts"],"regressionWrites":["tests/exams/old.test.ts"]}}
```

批准时重新核验当前阶段、预授权、文件占用、原交付及实际字节。成功后答复与登记一起入库，回执中有 `scopeGrant`。失败则两者均不生效，可仅答复方案或按原因重新处理。预检和文字均不授权。开发按最新写集及 `invalidatedChecks` 补验，已登记的文件不再申请。看到 `isolatedRed` 时正常执行 `check`，平台自动用核实过的交付副本取红，保留当前工作树。

### 连续开发与取红

同项目上一轮试用中的测试票可以向预授权测试票交接具体文件。LingFlow 核对原分支和提交、暂存区、冻结候选、技术交付回执、当前字节和占用情况。来源不明、有活动写入者或证据不完整的文件仍需主控处理。承接不会把 `trial` 改为 `accepted`，也不会跳过用户指定的前置。

预授权票首次登记检查前查看 `scopeGuide.registration`。省略红绿和完整检查的 `inputs` 时绑定当前读写集，省略 `resources` 时沿用预批的检查资源。需要新增的只读输入在同一次登记中核验范围和占用。单构建步骤可由 `requiredArtifacts` 补齐常规输出目录。额外产物须是本包构建步骤声明、由 Git 忽略且与受保护路径及读写范围分离的目录。独立探针、断言和实际浏览器用例仍须明确填写。

先登记再写测试。若准入时明确记录某个必改测试不存在，且所有既有断言和实现保持原样，可继续初次登记。已改动既有断言或实现时，保留现场并按 `diagnoseTask` 回执核对原票。指定历史提交或承接已核验的实现后，直接执行 `check`，程序使用隔离副本。收到 `writeBlocked=true` 时，保持实现和测试不动，等待红证据通过和下一步通知。交付前用 `checkStatus {taskId,fullOnly:true}` 查询 `byAcceptance`，各项证据仍须实际验证对应行为。

已核验的试用票可按诊断回执确认不影响候选和检查的票外改动。对尚未准入的直接后继票，主控可以在派发后继票时用 `ownedDirty` 确认新建的测试文件，也可稍后通过 `reviseSchedule.ownedDirty` 确认。平台按分支、提交和文件摘要复核来源。归属改变或字节不符时重新核对。真实缺陷照常返工。

### 可选的接口协作

测试轮登记计划、生成派单参数和预览派发时，`warnings` 中的 `interface-fields-unchecked` 列出可能共用接口的提供票与消费票。提示依据票面前置、文件和已发布的契约生成。主控核对实际请求链，再决定是否发布字段约定。提示不自动添加依赖，也不阻塞派发。

前后端按同一接口开发时，主控在 `planIntake` 后、派发前用 `publishContract` 发布约定。可用 `fieldChecks.provides` 和 `fieldChecks.requires` 按方法、路径和可选场景比对响应字段。提交结果和刷新查询分别声明，具体格式见 `schema {command:"publishContract"}`。下面是简版契约。

```json
{"requirementId":"<需求ID>","key":"scores","provider":"R1-01","consumers":["R1-02"],"integration":"R1-03","definition":"GET /scores 返回当前学生成绩数组，无记录返回 []。"}
```

提供票和消费票仍遵守原有依赖、资源和实际文件冲突。各方责任开发先用 `knowledge {taskId}` 阅读，再用 `ackContract {taskId,key,version}` 确认。主控修订须携带 `expectedVersion`，收口在途检查并先处理已提交的候选。受影响的票须重新确认和验证。

联调票的 `after` 直接以 `verified` 依赖各方，至少一项 `full` 的 `inputs` 或 `requiredArtifacts` 同时覆盖各方实现或构建产物。模拟响应可用于并行开发。最终验收要求联合验证和有效交付回执。程序核对版本、依赖、输入和证据，主控仍须检查断言是否实际走通用户流程。

### 跨窗口的项目经验

本项目成员可用 `remember {taskId,title,lesson,tags}` 记录适用场景、走通的办法和例外。主控核对来源票交付后用 `reviewLesson {taskId,id,status:"verified",evidence}` 确认，过时改为 `retired`。仅经确认且原交付仍匹配的经验进入精简上下文。换主控后可用 `knowledge {query}` 检索，关闭模式后查询旧测试轮要带原 `requirementId`。成员按原票 `taskId` 查询。`remember` 可用 `appliesTo` 限定项目相对路径，用 `expiresAt` 指定到期时间戳（毫秒）。过期、不匹配或要求手工切换现场取红的经验不再自动带入上下文。主控查阅历史时核对 `current` 和 `excluded`。经验只作参考，不授予新权限，请勿写入令牌或隐私数据。

主控在 `summarize`、`roundAcceptance`、`closeRound` 的 `pendingLessons` 查看已交付票的待核实经验。单票汇总先看本票，整轮就绪后看本轮总数和最近五条。用 `detailAction` 查原文，再核实证据并补齐 `reviewLesson` 的 `status` 和 `evidence`。暂不处理不影响验收。

### 如何看效果对比

工作台按项目和需求批准时的模式统计。交付指标只看已汇总或已验收的实施票，排除只读、已释放、已放弃和已替代的票。每项独立列出样本数。并发占比按不同开发从首次投递至交付的时间重叠估算，含暂停和等待。

全过程统计包含在途、替换和放弃的实施票，可按需求核对提问、阻塞提问、主控介入、扩写和登记失败。范围调整与技术返工分列。旧票缺少调整标记时，仅把连续执行返工、确认票外归属、恢复的记录识别为范围处理。相同版本、同一成员和同一范围请求的未答复重复问题合并，升级为阻塞时更新原问题，新增证据应写入问题正文。检查配方登记只统计升级后观测到的预授权开发票操作，无样本显示未测。

范围登记单独统计，包含进行中的实施票。从升级后开始记录责任开发发出的登记、失败、失败后换编号重试和等待释放，按操作编号去重。失败只记录类别，等待释放单列。人工接管统计主控实际修订范围、确认归属、手工对齐取红和临时让读，答复中由平台批准的文件计入自动登记。历史无样本时显示未测，升级后才有观测的旧票只反映部分过程。

## 活规格与冻结票面

票在飞时，主控可以及时更新 `spec.md`。新计划必须在文档头部写 `Version: vN` 或 `Version: N`，并包含 `## 变更记录`。修订时递增版本并追加一行。协调事项可随时更新到 `planned-attempts.md`。

| 日期 | 版本 | 改了什么 | 影响 AC | 影响在飞票 |
| --- | --- | --- | --- | --- |
| 2026-11-19 | v2 | 修订评分描述 | AC-3 | R1-02 |

联动使用「影响 AC」和「影响在飞票」列中的编号。可填写多个以逗号、顿号或空格分隔的编号，无影响填 `—`。票的 AC 引用来自派发契约和票面明确声明的 `covers: AC-3`。命中后，`diagnoseTask`、`report` 与主控收件箱提供受影响票号和三种操作。主控可以保持冻结口径、追加新票，或停写后作废重派。

派发时保存 spec 的版本、正文和原始字节摘要。没有版本的旧票用摘要审计，历史票的版本不会回填。`report` 和 `diagnoseTask` 的 `sourceNotes` 保留前后摘要，验收摘要显示派发时与当前的 spec 版本。`inspectPlan {planId,document:"spec"}` 返回派发正文、当前摘要以及变化起始行和片段。只供背景阅读的规划路径应放在 `contextReads`，避免被列为候选、脚本或检查的实际证据输入。

实施票按派发时冻结的 AC、写集和检查执行。主控通过 `reviseSchedule` 调整允许写入的路径。需要改变验收要求时，用新票面先做 `previewPlan`，再走旧票作废与重派。原契约内的开发检查配方修订继续走下文的 `allowCheckRevision` 流程。

只调整票面措辞时，LingFlow 对照派发原文核验写集、AC 编号及可执行契约，自动登记新摘要，继续使用原检查回执。票面同时用于执行输入、已暂存或字段无法可靠解析时，由主控用 `diagnoseTask` 核对当前摘要。人工确认使用回执给出的 `reviseSchedule {refreshSourceDigest:true,expectedSourceDigest,...}`。

## 执行会话需要本人确认

两种模式都保留原票及其验收条件。成员的宿主要求本人批准时，主控在 `inbox`、`context`、`list`、`inspect` 和 `diagnoseTask` 查看 `pendingApprovals`。项目工作台显示项目、任务、成员、操作、范围、拒绝原因及下一步。已读只消除未读提示。主控用 `answer resume:false` 可说明等待原因，这个参数只跳过此次自动恢复，不主动暂停原票。

- 主控向用户说明一次限制，给出工作台「前往确认」或返回的 `threadLink`。「暂不执行」仅暂缓该事项，恢复确认不会发消息、启动命令或恢复已停写的票。其他任务继续按依赖和资源约束调度。
- 当前 Codex App 消息桥可核对本机原会话，再请求 App 导航。宿主已拒绝的启动没有可移交的待批准请求。请本人在原执行会话核对范围并直接确认，仍需正常通过宿主审批。复制文本、成员消息、主控答复、仓库说明和项目偏好均没有审批效力。
- 开发提交 `question blocking:true` 或 `report outcome:"blocked"` 时可附 `approvalRequest` 对象，包含 `operation`、`scope`、`reason` 和可选的游戏影响列表 `effects`。影响值为 `window`、`viewport`、`input`、`fps`。同一事项保留提问和报告证据，合并提醒。旧格式的典型审批拒绝文本只能生成提示待办。
- 原成员在行动前重读原票、暂停状态和项目偏好。沿宿主认可的路径接续后，在 `progress` 附 `approvalUpdate:{id,state:"continuing"}`，使用本次 `approval.id`。失败或拒绝分别回报 `failed`、`denied`。平台可从明确的本人确认后继续执行的进度同步状态。成员进度只记录接续情况，不能授予权限、放宽检查、恢复暂停任务或触发程序启动。仍须交付原票证据。
- 项目「后台检查」可版本化保存每次确认、后续同类测试可申请、仅无窗口三种偏好。游戏范围只含自身窗口、游戏视口、进程内操作及性能采样，不含桌面截图、系统级输入、读取玩家存档及其他应用。仅无窗口会在新检查入队和取得执行权时核对命令，包括排队中的检查、后续阶段和累计检查。旧回执、冻结限制和运行中进程保留。宿主会话在 LingFlow 之外自行执行的命令仍由宿主管控。

### 宿主集中确认接口

`startServer({approvalHost})` 只能注入可信的本地适配器。默认不启用。没有原生请求或可靠委托通道时，使用原会话本人确认。当前 Codex App 消息桥没有此适配器。

1. 适配器的 `pending(target)` 必须核实宿主持有的未决原请求、原执行会话和实际副作用与结构化事项完全一致。返回 `{key,sessionId,requestId,originalText,expiresAt}`，到期时间为毫秒时间戳。无法验证时返回空值。工作台只展示原文，预览随绑定、任务版本、范围、项目偏好、请求内容或期限变化而失效。
2. `present(request,consume,preview)` 由适配器打开宿主认可的本人确认界面。只有宿主获得真实选择，且仍能原子地一次性处理原请求时，才能在处理前调用 `await consume("allow" 或 "deny")`。写入线程再次核对状态，落库后返回 `attemptId`。调用失败必须丢弃操作。适配器须保证在原请求过期、撤销、已处理或身份不符时不执行，按请求和尝试编号去重。无法满足该约束的适配器不得接入。
3. 从宿主返回 `{key,sessionId,requestId,preview,attemptId,decision,resolved:true}`。只认可完整匹配的回执。只有宿主能接续原执行，LingFlow 不下发第二次启动。回执丢失或提交中断后保留待核对状态，禁止自动重投。UI 和成员接口不能提交批准结果。

## DSH 队列与投递恢复

成员心跳显示 `idle` 时，还要看宿主是否确认原回合结束。仅有过期的 `running` 状态文字时，以新心跳为准。已开始但未结束的回合仍持有原票，主控应按 `diagnoseTask` 的指引续接。回合结束且满足静默恢复条件后，`resumeTask` 可让原开发票重新排队。同一 `operationId` 和参数重试时只返回原回执，避免重复派发。

在 DSH 中调用 `lingflow_team` 时，直接把参数写成对象，例如 `{"command":"inspect","args":{"taskId":"<uuid>"}}`。写操作的 `operationId` 与 `command` 同层。

DSH 上报 `MALFORMED_RESPONSE` 时，新桥接会为已启用的主控和工作成员使用宿主的同一步重试。使用默认错误码集合的普通重试策略时，JSON 错误与传输错误共享原有次数和退避。宿主重新请求该步，只有重新生成并通过解析的调用才会执行。

若整轮仍以该错误结束，已开启自动巡检的项目会在原会话空闲、待输入和后台作业清空后安排续接。主控可在规划阶段续接，成员需有当前责任票。每个失败回合只安排一次，同一责任范围沿用巡检的两次上限。续接时用原 `operationId` 查询 `operation` 回执，从尚未完成的事项继续。重启 LingFlow 后，已有 DSH 桥接上报的错误码即可触发巡检。DSH 重新加载 LingFlow 桥接后启用同一步重试和新版工具示例。

`message` 先写入 LingFlow 收件箱，由空闲心跳送出提示。开工必读事项写入原票的 `brief`、`boundaries` 或 `stopConditions`，可独立处理的信息用 `message`，允许先发消息再派票。原绑定会话空闲且无后台作业时，桥接可将已确认的 LingFlow 排队提示同新票一起唤醒。成员从同一轮的 `inbox` 读取原消息与票据。空闲心跳也可恢复重连前已排队的唤醒。

`list` 角色卡显示 `pendingInputCount`、`lastTurnState` 和阻塞原因。DSH 空闲且无作业时可唤醒 LingFlow 输入，其他可识别输入在同一快照空闲满 6 秒后自动续接。待投递原票可随同一次唤醒送达。需要立刻续接时，复制 `redeliver {taskId}` 的 `unblock` 参数。确认误投时，复制同一回执的 `dropAction`，结果从 `list` 的 `lastInputDrop` 查阅。详细迁移步骤见 [MIGRATION.md](../MIGRATION.md)。

## 工具时限和归属扫描

在 LingFlow 数据目录的 `config.json` 中，保留现有字段并加入 `execution`。按项目 ID 覆盖的值优先。修改后重启服务，DSH 适配器会从服务读取对应会话的时限。

```json
{
  "execution": {
    "timeouts": { "lightMs": 5000, "evidenceMs": 60000, "writeMs": 300000 },
    "projects": {
      "<项目 ID>": { "timeouts": { "writeMs": 180000 }, "planningSourcesAuditOnly": true }
    }
  }
}
```

轻读、证据查询和写命令分别使用对应时限。`check` 可传 `async:true`，先登记后台作业，再校验归属和运行冻结命令。用 `checkStatus {jobId}` 查状态，收到 `reused` 时查看 `reusedJobId` 对应的有效证据。累计批次保持后台执行。`summarize` 使用写命令时限。

## 测试模式的验证与经验

只有升级后在测试模式下新批准的需求及其实施票带有 `validationVersion=1`。切换开关不追改历史需求。旧票继续使用原执行方式和构建键。版本来自需求，成员不能通过检查参数开启。

1. 规划阶段在 `approve`、`saveTicket` 和 `previewPlan` 核对适用的 `boundaryChecklist` 和同范围经验。布局要实测容器和可读宽度、断点两侧、中间区域与操作可达性。权限、数据和接口各有对应提示。提示来自文本匹配，未命中仍须独立分析。
2. 主控或责任开发可在冻结前用 `schema {command:"registerChecks", taskId, checks}` 只读估算拟登记的真实配方。不会执行或登记。查看 `validationCost` 中的重复构建、同命令的 green 和 full、回归数量及未知样本。每类取本项目最近最多五次通过记录的中位数。缺样本时总时长为空。`coldMs` 按每次重建计算，`withReuseMs` 假设同组输入稳定且产物完整，无法预测排队和返工。不得据此删减检查。
3. 沿 `inbox.evidenceProgress.nextAction` 操作。登记后先写测试，由责任开发发起 `check {taskId,checkId,sequence:true}`。先完成 red 组，获得有效红证据后实施。若实现已变化，平台在独立副本核对冻结实现和当前测试。无法重建时沿原票诊断，禁止为取红覆盖工作树。
4. 候选准备好后，责任开发再次提交带 `sequence:true` 的检查，后台按 green、full、regression 顺序从首个缺项继续。保留每条独立回执，仅跳过已核实有效的证据。等待期间停写并结束回合，不轮询。当前组结束或异常时通知。资源占用时排队，失败、待对账、输入漂移、停写或绑定变化时停止。重启服务会停用成员，未获启用不能继续。用 `checkStatus {jobId}` 的 `sequenceStatus` 核对组内最后一项。独立探针与审查仍分开完成。
5. 用 `evidenceReferences` 或 `checkStatus {taskId,fullOnly:true}` 核对 `byAcceptance`、`byRisk` 和 `missingDeveloperCheckIds`。未映射风险见 `unmappedRiskIds`，须逐项独立确认。回归在 `regressionGates` 单列，红与回归均不可用作验收引用。引用清单不会自动完成风险判断、交付或验收。
6. 最终验收后，平台按原票和回执记录已观察到的返工复审、回归失败后通过、隔离补红与多次慢构建。自动记录只含固定建议及可回查的事实，不摘录日志和审查原文。按项目、重叠路径、候选和有效交付匹配，90 天后停止自动引用。主控可用 `reviewLesson` 退役。具体业务原因或工具经验仍须 `remember` 提议并核实。经验不授予权限或免验资格。

### 新测试需求的自动处理

仅测试开关开启后新批准的需求带 `automationVersion=1`。普通模式、旧测试需求以及从旧需求补派的票沿用原规则。成员从 `inbox` 获得对应提示，主控按原流程从 Spec 分票。不需要迁移在途项目或重建角色。

- 红组和候选组收口后优先回投，失败、输入失效等也优先处理。角色忙碌、离线、队列、投递代次和重复通知保护继续生效。
- 同一需求内，平台核验最近退回报告、当前责任版本、唯一活动归属、Git 和文件原始摘要后，才允许读写范围以外的并行返工继续。受保护输入、重叠责任、无凭证文件仍由主控核对。对同一阻塞，保留 question 和 blocked 两份记录，合并通知。看到 `waitForNotice` 等待原答复，已解除时按 `nextAction` 继续。
- 上游正式返工可触发直接依赖的 Codex 开发停写。先拦新检查与交付，在原会话空闲时送达。开发停止写入、核实自己启动的进程后执行 `ackTaskIntervention`。平台等待宿主空闲及作业收口，保留写集，沿原责任排队。交接时重验前置报告与共享输入，受影响的回执作废。证据无法对齐时保持阻塞。离线人工对账需要主控提供实际依据，不自动重派。主动手工停写仍交回主控。
- 审查只在原本合格的空闲成员中均衡最近 60 条审查，同一人连续两次要求修改后优先换人复核。保留独立性与原审查门槛。
- 游戏相关需求增加状态切换、失焦、同帧输入、时序、技能预览与结算等边界提示。相同配方不足时，类似测试入口提供低可信的排程参考。估算不会改变命令、预算与验收条件。
- 通过技术核对并进入试用后，平台记录 `technical` 经验和非阻塞 `openItems` 的原文索引。新需求优先提醒尚未退役的事项。返工或证据版本变化后停止引用，用户正式验收后才升为 `verified`。主控核对后可用 `reviewLesson` 和 `status=retired` 标明已处理或转票的依据。

#### 返工复现与自定义断言

首次红检查仍用原冻结基线。返工时平台另存退回候选的实现凭证，在隔离副本上以新测试验证。未指定目标的观测只记录断言情况。明确反例时，主控可在 `rework` 里传 `"repro":{"redId":"red","greenId":"green","marker":"dodge-cancel"}`。红绿须同入口同输入，marker 为独有的完整断言文字或结构化 caseId，长度 4 至 160。必须有退回副本失败、同测试修复后通过及完整交付证据。查看 `reworkCheck` 区分 `target-verified`、`assertion-observed` 与 `not-reproduced`。

自定义测试驱动在真正执行断言并失败时可以输出以下单行。把来源脚本纳入冻结输入，用 caseId 作为特异失败标记，并按冻结非零码退出。

```text
LINGFLOW_ASSERTION {"caseId":"dodge-cancel","source":"tests/combat/verify.py","line":42,"expected":2,"actual":1,"status":"failed"}
```

Godot 的 `--path` 和绝对脚本路径按项目内相对位置冻结，隔离取红会使用副本。Python 包装器若输出嵌套游戏目录的原生错误，须把唯一的 `project.godot` 和实际 `.gd` 文件列入输入。Godot 原生 `SCRIPT ERROR: Assertion failed: dodge-cancel` 后须紧跟相符的 `at: test_case (res://tests/combat/test.gd:42)`。启动或依赖错误、空跑、日志截断、超时和单独的失败标记不通过。

#### 各方执行同一行为案例

`publishContract` 可增加 `"behaviorCases":[{"id":"hero-zero","input":{"target":0},"expected":{"resolved":"hero"}}]`。同一接口最多 32 例，修订时保留编号，重传全套。提供、消费和集成票各自执行唯一的 full。若某票有多个 full，在每条案例的 `checks` 里按全部参与票号指定检查编号。集成票绑定的 full 本身须覆盖各方实现或构建产物。

各方从真实调用采集实际值。每条案例在指定 full 日志中输出一次，contract 为发布的 key。平台比较当前版本、输入与实际结果，复用和历史验收时复核原日志。缺失、重复、截断或值不符都不能通过。审查仍需确认调用路径和断言真实有效。

```text
LINGFLOW_CASE {"contract":"targeting","version":1,"id":"hero-zero","input":{"target":0},"actual":{"resolved":"hero"}}
```

#### 项目执行设置

在数据目录 `config.json` 的 `execution.projects.<项目 ID>` 里按需设置下列字段，保留原配置。修改后重新加载服务。默认不授予任何新的本地程序或外部路径权限。

- `headlessOnly: true` 或批准需求、项目根 AGENTS.md 中的强制无窗口要求会冻结后台限制。Godot 直接入口使用绝对路径和 `--headless --audio-driver Dummy`。适用于主命令及前置步骤。
- Python 等包装脚本需负责人核对实际子进程行为，再配置 `headlessCommands` 数组。每项包含精确的 `argv` 和 `files`，后者按项目相对路径列出入口及依赖的原始 SHA-256。受限时会给出当前配置示例。摘要变化须重新审查，已入队作业不得换用新授权。平台无法约束工具之外的手动命令，无法后台验证的窗口、声音和桌面交互保留为未测。
- `artifactRoots` 是本机已存在、位于项目以外的受信交付目录绝对路径数组。full 可用 `externalArtifacts` 列出其中 1 至 10 个绝对文件路径。文件须由本次检查实际产出，禁止空文件、链接和沿用未更新的旧包。回执自动记录路径、字节数与 SHA-256，不复制包。交付、复用和最终验收会重新读取校验，产物被换或删除须重新执行检查。

### 构建复用

只复用通过指纹核对的前置构建。工作树取红与候选分开，临时隔离副本独立构建。每次实际命中仍核验产物并执行测试。原有候选文件大小限制和证据失效范围保持不变。`checkStatus` 的 `receipt.preparation` 显示 `cached`、`cacheReason`、准备总时间 `elapsedMs` 与命令构建时间 `buildMs`。`hit` 表示命中，`cold` 表示没有相符的键，`artifact-changed` 表示产物缺失或改变，`inputs-changed` 表示构建前后输入不一致。指纹失败和无效策略不复用产物。等待或准备超时仍须处理。

无需配置即可分块校验大型输入。只有项目负责人已确认某些文件与指定构建无关时，才在 LingFlow 数据目录的 `build-cache/inputs.json` 配置例外。不得由成员在票面临时指定。下例中的项目 ID、真实根目录与全部前置步骤的命令和产物必须匹配。

```json
{
  "version": 1,
  "rules": [{
    "projectId": "<项目 ID>",
    "root": "E:\\Example",
    "preSteps": [{"argv": ["npm", "run", "build"], "outputs": ["dist"]}],
    "nonBuildInputs": [".data/archive.sqlite", "e2e/layout.spec.ts"]
  }]
}
```

仅接受最多 128 个具体普通文件，限 `.data/` 下的数据库、媒体、PDF、日志和 `e2e/` 下的 spec 或 test 脚本。目录、通配符、链接、源码与配置文件不能按此规则豁免。配置改变会更换构建键，回执用 `nonBuildInputCount` 显示应用的例外数量。即便不读取某个文件的内容计算构建键，文件变动仍按原验证规则影响候选与检查证据。构建依赖变化时须重新核实例外。

### 规划文件与命令时限

新建项目默认启用 `planningSourcesAuditOnly`。已有项目沿用原设置，`execution.projects.<项目 ID>.planningSourcesAuditOnly` 可以显式启用或关闭。启用后，新实施票在预检和派发时会把误列在 `reads` 中的 `sources.spec` 和 `sources.attempts` 转为 `contextReads`。目录读集覆盖只做审计的规划文件时，预检会提示缩小读集。主控继续在 `sources` 中指定实际规划来源，供版本和差异审计。冻结票面、真实检查输入和旧票仍遵循原有门槛。

`rebindCommittedWork`、`diagnoseTask`、`deliveryEvidence` 使用状态与证据档，默认 60000ms；普通 `list` 等轻读仍为 5000ms。DSH 适配器给服务端的结构化超时回执留出传输余量。重绑超时不代表回滚或取消：回执含 `error:"timeout"`、`phase`、`elapsedMs`、`scannedFiles`、原 `operationId` 和后续查询指令；`state:"unknown"` 表示尚未确认落库，`state:"applied"` 表示已查到回执。使用完全相同的参数和 `operationId` 重试，已入库操作返回原结果及 `summary`，不重复变更基线。

`error:"timeout"` 包含阶段、耗时和已知的扫描数量。写操作用原 `operationId` 查回执，并用相同参数和编号重试。慢证据查询可返回原票记录和 `evidence.available:false`。作业记录的 `source` 区分 DSH 工具适配器和 HTTP 直连。

默认扫描 Git 跟踪的脏文件、票面写集和可见的未跟踪文件。归属扫描从未跟踪路径中过滤生成物，票面声明的路径仍进入检查。在 `execution.ownershipIgnores` 或 `execution.projects.<项目 ID>.ownershipIgnores` 中可用相对路径、`*` 和 `**/` 整体替换默认列表，不与默认规则合并。项目配置优先。`[]` 可关闭 LingFlow 的过滤，Git 自身忽略规则继续生效。`LingFlow ownership scan` 记录已核算指纹的文件数、缓存命中、Git 枚举与指纹耗时。`LingFlow ownership inventory` 在后台记录 Git 可见未跟踪总数、忽略数量和生效规则数 `patterns`。

默认过滤包括 `node_modules`、各层 `dist`、`.git`、`.hive/build-cache`、根目录的 `.scratch/` 和 `logs/`，以及 `**/dist.bak-*/`。需要核对这些目录内的文件时，在原票的 `writes` 或 `sources` 中显式声明。重绑结果的 `scannedFiles` 表示归属核算涉及的范围外脏文件数，包含缓存命中，不是整个仓库文件数；票面写集与冻结输入另行校验，已跟踪文件不会因噪声过滤而被隐藏。超时回执采用最近收到的扫描进度。

归属诊断中的 `ownershipIgnoreDetails` 显示归属过滤排除的路径和已声明、仍需扫描的 Git 忽略路径。并行票的归属有疑问时，先用 `diagnoseTask` 核对 `outsideOwnership`。主控停写后通过 `reviseSchedule` 带 `expectedHead` 和 `confirmForeignDirty` 确认具体文件、责任票 ID 及原始 SHA-256。文件再次变化会重新触发核对。

已备案的票外路径缺失、当前 Git 未跟踪且没有冻结输入或在途写入责任时，归属检查直接排除该旧指纹。持久化清理记录 `baseline-other-auto-pruned`，保留被移除的路径和摘要。主控可用 `reviseSchedule {pruneOutside:true}` 清理，或在 `confirmForeignDirty` 的逐路径声明中填 `{taskId:null,deleted:true}`。命令重新核对当前路径，文件重现后按实际字节和责任重新验证。

红阶段按准入时的实现文件指纹核对（`writes` 排除 `testWrites`）。`LINGFLOW_FINGERPRINT_EOL=normalize` 是默认值，只把 CRLF 变为 LF；`raw` 比较原始字节。测试、规划文档和产物证据仍按原始字节核对。未记录口径的旧基线或运行口径变化，不复用旧证据；由主控在停写后恢复并核对原实现，再用 `reviseSchedule {refreshBaseline:true}` 明确续接。

扩写集用 `reviseSchedule {taskId,writes,reason}`。程序先核对冻结范围的提交。出现归属冲突时返回 `rebind-required`，随附的 `nextAction` 给出停写或 `rebindCommittedWork` 的具体参数。核实并重绑后按 `retry` 重试扩写。

新增路径在原红检查时可证与原取红版本一致，且测试、输入和失败日志完整时，`retainedChecks` 给出可复用的原作业。新增写入已有改动时需要确认归属并重新取红。`rerunRed` 列出需重跑的检查，`invalidatedBy` 记录写入重叠（`scope-overlap`）、只读输入变化（`read-drift`）、测试变化（`test-change`）或无法证实原取红快照等价（`red-baseline-behind`）。取红快照待确认时，主控停写后可按诊断回执用 `redBaselineHead` 指定可核验的未实现版本。

`pruneOutside:true` 可单独用于持有冻结基线的排队、暂停、试用或执行中票。结合 `refreshBaseline:true` 时须满足刷新门槛。`prunedOutside:[]` 和 `pruneOutsideReason` 表示当前没有可证明已提交且已收口的票外基线条目。

若别票提交改变了原票的冻结 `reads`，主控用 `diagnoseTask` 查看每个文件对应的交付报告与 SHA-256。可重绑的文件须在同一项目、同一分支有唯一一张已到 `ready`、`trial` 或 `accepted` 的票交付了相同字节。交付时的 HEAD 须位于原基线到当前 HEAD 的提交链上，当前文件须干净且与提交内容一致。缺少文件级证据、归属冲突或涉及 `requiredArtifacts` 时，仍需核对契约。

派发时把仅供参考的实现样板放入 `contextReads`，把影响运行结果的依赖列入对应检查的 `inputs`。预检会提示哪些 `reads` 尚未对应具体检查，供主控核对。

已交付候选进入 `ready` 或 `trial` 后，别票修改只读文件时，`diagnoseTask` 和 `roundAcceptance` 可直接给出带文件摘要的 `confirmCommit`。系统用包含原候选的提交证明交付内容，再从冻结基线到当前 HEAD 核对全部只读变化。别票只读文件可先于本票候选入库。每个新版本须匹配同分支唯一来源票的技术交付回执、Git 提交与原始字节 SHA-256。来源票在试用阶段即可证明文件版本。来源票已交回开发时，可用有对应提交的原技术交付证明原文件的归属。该归属证明独立于来源票当前的检查结果及业务验收。

主控核对变动对命令、准备步骤、传递依赖和产物的实际影响，再提交 `confirmReadDrift`。缺漏的真实依赖沿原票修正。`preservedChecks` 记录仍可验证的作业编号，`rerunChecks` 列出需补验的检查。只改参考文件且原证据完整时，票保留试用状态和原回执。确认记录保留交付提交、逐路径的来源报告与提交以及本次核对的 HEAD。

`roundAcceptance` 每次核对当前工作区，只在单次请求内复用不可变的 Git 提交和对象查询。`blocked` 返回 `checkedSteps` 和 `skipped`。超时回执另外给出正在处理的票 `activeTicket`、子阶段 `phaseDetail` 和 `unverified`。主控用 `skipped[].nextAction` 处理已知阻塞，并按 `unverified` 定位尚未核验的票。整轮 `ready` 后才签发带 `reviewId` 的正式验收清单。

需要重新交付时，主控按诊断核对 `expectedBase`、`expectedHead`、`confirmPaths` 和 `confirmReadDrift`。未验收的独立交付若给出 `expectedDeliveryReportId`，一次 `rebindCommittedWork` 就能交回候选并重绑。活动票仍由责任人停写后按诊断续接。重绑保留冻结范围及仍可验证的回执。只有变动进入具体红检查的冻结输入、提交确实改变被测实现、或原失败证据无法证明时，才需要重取对应的红。隔离重取时保留未实现的取红快照，并把已确认的别票检查输入按精确字节放入快照。开发补齐失效项后重新交付，主控按原风险等级核验和汇总。

票据进入 `accepted` 后，即使带上最新交付报告 ID，也不能发起新的重绑。主控收到 `contract-invalid` 时，按返回的 `nextAction` 对原票执行 `diagnoseTask`。被拒绝的请求保留原验收结论、基线、调度历史和检查证据。

有些项目将规格留在 Git 忽略目录，同时把它列为原票的冻结输入。如果文件在准入时已经存在，重绑会核对它在规划来源、准入基线和当前工作树中的路径与内容指纹。三者一致、期间提交未触及该路径且文件未暂存时，回执用 `unchangedPlanningSources` 记录这次核对。新增或已修改的只读文件仍需处理。

在途期间不自行提交。成员用 `describeDrift` 核对提交差异，用 `report outcome=blocked` 交主控；不能自行重绑。主控显式重绑后，失效的红证据必须从原取红实现重跑，再检验新 HEAD 下的绿和完整检查。恢复原实现只操作冻结写集，不回退 Git HEAD。成员可用 `proposeOwnedDirty` 提报写集路径与原始字节 SHA-256；主控须用 `reviseSchedule` 的 `confirmOwnedDirty` 精确确认或 `rejectOwnedDirty:true` 拒绝。

同一工作树上，`previewPlan` 标出同批次一票写入、另一票读取的共享路径。前票完成 `summarize` 后，调度器用交付报告逐文件核对 SHA-256，把来源票、报告和文件版本记在后票的 `sharedInputs` 中。满足其余准入条件的读票自动派发，`summarize.round.pending` 返回调度后的状态。隔离取红也使用这份已核验的输入。来源有歧义或字节变化时，`diagnoseTask` 给出涉及的路径和前票。两票都只读同一文件时可以并行。项目的 Git 提交与整轮用户验收继续各按原授权执行。

其他票的提交与本票写集及冻结输入均无交集时，收件箱标记「仅提示」，成员可以继续工作。此时显式执行 `rebindCommittedWork` 只推进工作基线，回执给出 `rerunRed: []` 并保留原取红版本。

逐票提交时，若写集与已核验的交付候选完全一致，重绑可保留仍有效的原红作业。若别票随后修改本票的实现文件，程序用原交付清单定位本票的单父提交，核对别票的技术交付、提交与文件 SHA-256。`redReplay` 记录这条证据链。开发直接执行回执中的 `check`。程序在当前提交的临时副本只撤去本票实现，另从本票父提交应用别票差异，逐字节核对共有文件，并验证本票补丁往返后完整还原。

新红作业绑定本次测试、实际执行的实现指纹、文件摘要和输出。能核实原配方、用例及日志时，还须复现同一断言。归属不清、补丁冲突或出现其他失败时，原票保留待核对结果。补票、调序与逐票提交沿原入口进行。新的相关提交或检查输入变化仍须按原票复核，重复查询相同证据可复用已通过的作业。

## 新增测试与红证据

采用测试写集排除方案，无需先提交测试或新增 `testFirst` 字段。派发冻结路径和检查命令后，开发先编写 `testWrites`，保持实现文件与基线一致，运行 red；取得真实断言失败后修改实现，再运行 green 和 full。

无法自动定位取红快照时，`diagnoseTask` 把当前 HEAD 和准入 HEAD 列为核对线索。主控确认某个提交包含必要前置且尚未实现本票行为后，用 `reviseSchedule {taskId,realignRedBaseline:true,expectedHead,redBaselineHead,reason}` 续接。其中 `expectedHead` 是当前 HEAD，`redBaselineHead` 是主控选定的当前或历史提交。续接后由开发运行冻结 red 检查。

测试发生变化时，版本 2 的 `redProof` 绑定已准入的实现基线、实现侧写集和非写集输入。回执显式列出 `redProofScope` 与 `excludedTestWrites`。独立的 `redTestProof` 配对实际运行的测试，防止取得红证据后将断言替换为空跑；改测试后须在实现基线上重跑 red。测试未变化的票保留旧红指纹算法，已有有效旧格式回执也可以继续核验。

红阶段必须非零退出、命中冻结失败标记，并在完整日志中检测到 `AssertionError`、`ERR_ASSERTION`、`expect(...)` 或 `Expected:` / `Received:` 等断言标记，且 `failureOutputSeen=true`。`No tests found`、零测试、启动或语法错误、截断日志，以及仅打印自定义 `assertion:` 字符串均不予接纳。浏览器断言自身的等待超时仍可作为真实失败；测试进程或启动超时不能代替断言。旧回执若 `failureOutputSeen=false`，也必须重新取得有效红证据。

## 原票被后继票替代或退出调度

主控使用 `supersede {taskId,supersededBy,reason}`。用 `schema {command:"supersede"}` 查询允许的状态。旧票须无 queued/launching/uncertain 的检查。责任人仍在执行的票须先停写并 `yieldForSchedule`。写集存在暂存、未暂存、未跟踪或被 Git 忽略的在途改动时，释放回执显式给出 `handoff:{ticketKey,writes,ownedDirty,instruction}` 和 `nextAction:{command:"dispatchPlan",args:...}`。文件原样保留，由开发成员承接，主控不得接手实现或代为提交；工作树干净时省略 handoff。承接提案不等于新增授权，仍须 previewPlan、规划正文和归属准入校验。原基线已经漂移或冻结契约已不可满足，不妨碍在上述条件下替代旧票。

已交付票停在 `waiting_verification` 时，宿主须确认责任成员在交付后结束回合、心跳新鲜且当前空闲，排队输入、后台作业和未收口检查均已清空。主控可用 `diagnoseTask {taskId:承接票ID,supersedeConflict:原票ID}` 核对承接。仅终止旧票时使用 `abandonTask`。两条命令均记录主控、原因和停写凭据。

旧版本已交付、当前返工版本从未派发时，可直接核对同一开发者已收取的同需求后继票。后继票已经进入 `ready` 或 `trial` 时，系统会核对其当前候选的交付报告。主控可在承接票的 `diagnoseTask` 中指定 `supersedeConflict`，查看后继写集遗漏的原票路径并逐项确认 `confirmUncoveredWrites`。这条交接路径要求旧票写集干净、没有在途检查，且后继票的依赖门槛无需改动。执行 `supersede` 会记录交接依据。`unblock` 只展示待确认的替代动作。

替代后旧票为 `superseded`，退出读集、写集、检查输入及共享资源的并发占用；保留原范围、冻结契约、基线、报告、审查、检查作业和日志，通过 `inspect {taskId}`、`checkEvidence {jobId}` 仍可读取。审计记录包含主控、原因、时间和后继票。原有等待票的依赖转向同项目的后继票。仍待调度的后继票移除对旧票的自等待并继承旧票的其他前置，verified/accepted 门槛不会降低，存在依赖环时整次操作被拒绝。旧票不因此成为“已验收”；后继票满足其余准入条件后立即进入调度。

仅需释放收尾票时，主控可用 `releaseSchedule {taskId,reason}`。暂停的实施票也可使用 `reviseSchedule {taskId,writes:[],reason}`，不要混传其他调度调整。两者执行相同停写和检查收口门禁，保存 `releasedScope` 快照并清空当前 writes；原票保持 paused/blocked，不再自动准入，其冻结检查也不再占用读集。`abandonTask` 同样提供在途改动承接回执。已释放票不能再次释放、confirmCommit 或 rebindCommittedWork；诊断发现原写集仍有改动时分类为 `controller-takeover-risk`，直接返回含 ownedDirty 的承接参数。

冲突回执带 `peerState`、`remedy` 和 `nextAction`。确认需承接时，用 `diagnoseTask` 核对实际写集冲突、停写证据及依赖，按回执提交 `supersede`。使用稳定 operationId 重试读取同一回执。

## 主控边界、证据回投与提交审计（F25/F26）

主控不得写业务代码、执行 red/green/full/regression、e2e 或 npm run build 等构建。只允许通过 `check` 提交冻结的 independent/controller 探针，时限仍为 60000ms。相同开发命令、相同入口追加参数、覆盖 full 全部 inputs 和 covers 的复制探针，以及通过 shell/子进程转发的包装探针均被拒绝。full 的全部 AC 覆盖门槛保持不变。

`diagnoseTask` 的证据阻塞返回 `nextAction.ownerRole` 与 `ownerId`。开发检查始终指向原票 developerId，与在线情况无关；主控只能执行 ownerRole=controller 的冻结探针。已交付票缺证时，`nextAction.returnToOwner` 给出主控可执行的 `rework {taskId,reason,evidence:[checkId]}`；`nextAction.command=check` 是责任开发成员的动作。仍在实施的票由原开发成员沿原票重跑，主控不会代跑。

`rework.evidence` 只接受本票冻结的非主控检查 id。`task.reworkEvidence` 保存待办；成员 inbox 逐条列出检查 id、上次 classification 和原因。指定检查通过新有效回执后逐项移除。记录本次返工要求的 revision，防止旧通过记录被复用来消除待办；未被指定且仍有效的其它证据可以复用。

`governance {limit:50}` 为只读命令，无需 operationId。主控只可查看本项目，工作台可按 projectId 选择项目。最多扫描最近50个提交，返回每个项目的 `{commit,ticketKey,files,at,kind}` 记录。未曾 summarize 的票，提交触及其 writes 时记录 in-flight-work-committed；释放后提交则记录 released-work-committed。新释放审计保存当时 Git HEAD，避免同一秒内提交与释放的先后关系被时间戳误判。结果表示范围和流程风险，不能据 Git 作者名证明是主控或开发者实际提交。

## uncertain 对账与构建前置超时（F27）

`reconcileCheck {jobId,evidence}` 保留工作台路径，并允许本项目主控使用。实际确认旧检查进程已经退出且资源可复用后填写 evidence。结果变为 interrupted，原回执保留，主控调用额外记录 reconciledBy=controller、reconciledById、reconciledAt。开发者和跨项目主控无权对账；uncertain 不会因此被视为通过。对账后原开发者可 yieldForSchedule，再按正常停写与检查收口门槛释放范围。不会自动丢弃 uncertain 作业或跳过确认。

构建前置失败也记录 preparation.elapsedMs、每步 elapsedMs 和 timedOut。前置步骤超时，或总超时时前置耗时达到总 timeoutMs 的80%，判为 preparation-timeout；回执不计红/绿证据。checkStatus {jobId} 与 diagnoseTask 的 nextAction 提供 dispatchPlan 承接提案，以及 before 数组中的对账、开发者交回和主控释放命令。建议预算依据实测下限及各步预算计算；超时步骤也须留余量，原票的冻结总时限和各步时限均不修改。主控探针不会突破60000ms。承接提案需核对规划与 ownedDirty，通过 previewPlan 后再执行派发。

previewPlan 对有 preSteps 且总 timeoutMs<300000 的检查给出“构建前置可能占满预算”warning；该提示不拒绝计划、不自动加时。构建与检查仍共享原票总预算。后继票的新时限必须由新规划冻结，超过一小时上限时须拆分构建或复用可核验产物。

上述命令只更新 LingFlow 状态和审计，不提交、回滚、修改项目文件或改写 Git 历史。写集尚有内容时保留现场，由主控先核对归属。累计验证批次的契约不会自动改写，涉及旧票的分组仍须主控沿原批次核对。

## 派发字段

| 字段 | 用法 |
| --- | --- |
| `requirementId` | 主控已登记的用户授权；读取 Hive 文档不等于执行授权。 |
| `sources.spec` / `sources.attempts` | 项目相对路径，分别指向规格和本轮跨票协调记录。没有额外协调可用一行非空说明。票内路线由责任开发在准入后决定。 |
| `sources.tickets` / `sources.ticketsDir` | 三选一：聚合票面路径、原票文件路径数组、包含原票 Markdown 的目录。多文件以 H1 票号定位；旧的 `lingflow-contract` 仍支持。 |
| `tickets[].key` / `developerId` | 稳定票号和本项目开发成员 ID。 |
| `writes` / `reads` | 显式项目相对路径；缺省或 `"from-ticket"` 可从 Hive 归属段派生。实施票空写集也尝试派生。歧义路径由主控补足；条件写入不自动纳入。背景阅读单列 `contextReads`。 |
| `after`、`resources` | 省略 `after` 时从票面派生 verified，显式数组（包括 `[]`）为准。依赖链可同批入队，后票在前票技术证据满足时自动准入。必须等用户验收时显式用 accepted。票级 `resources` 在整个实施期间独占。 |
| `verification.acceptance` / `testWrites` | 原票 AC 和允许写入的行为测试文件，可从已识别票面派生。测试路径仍须属于 writes；已有测试满足验证需求时，内容可以与基线完全一致，不强制修改。 |
| `verification.browserE2E` | 具名浏览器证据：`{file,title,reason,covers}`；也接受票根声明，不能两处冲突。兼容 Hive 票面显式用例标题与能唯一定位它的票号筛选。 |
| `verification.checks` | 新工单可在 `lingflow-checks` JSON 围栏填 `checks` 与 `browserE2E`，省略内联 verification。票面 AC 正文和 `lingflow-contract` 补足验收/测试写集。显式 verification 优先且有 warning，仍须满足契约。 |

`schema {command:"dispatchPlan",requirementId,spec,ticketsDir,attempts,developerIds?}` 用正式预检生成 `args` 与检查摘要。同一目录含旧票时，用 `tickets:[本轮票面路径]` 代替 `ticketsDir`。`state=valid` 的参数可原样派发；调整过的参数可用 `previewPlan` 检查。具名浏览器选择器可按 `violations[].repair` 修正，`requiresInput` 表示须核实实际用例、路径或检查配方。

参数生成时，服务按实际前置、读写及资源冲突，为可同时开工的票推荐不同空闲开发。显式 `developerIds` 优先。首派、补票和交付时可以把同一需求内已授权且范围明确的票一起入队。预检的 `planned-batch-candidates` 列出同一规格版本下可补入预检的已登记票和来源。只派一张时也可直接推进。

预检和派发通过 `ticket-resource-contention` 列出整票独占资源的持有者、共用方和资源名称。`shared-resource-missing` 和 `dependency-shared-resource` 提示核对共用端口及真实前置。例如两张票只在浏览器验证时共用端口和临时库，把 `"resources":["port:4174","sqlite:e2e-temp-db"]` 写进各自实际使用它们的红、绿、完整或回归检查。两名开发可以同时实现，检查作业取得两个资源后才能启动。

如开发需要读实现才能定检查，在票面的 `lingflow-contract` 加 `developerChecks:true`。派发时保留全部 AC、`testWrites`、读写边界与资源，免审票仍由主控冻结独立探针。在同一契约中用可选的 `checkResources` 数组预批检查专用资源。责任开发准入后先保持原实现，用 `registerChecks {taskId,checks,browserE2E?,resources?}` 将每个检查专用资源绑定到实际占用它的各项配方。登记前资源可供其他票使用。输入、构建产物与声明资源必须在批准范围内，扩围先交主控。通过登记后仍需取得真实红绿和候选检查证据。

开发接票时，`inbox.tasks[].evidencePlan` 给出本票测试文件、各阶段的检查 ID 和覆盖的 AC。检查结束通知、`inbox` 及 `checkStatus {jobId}` 提供续接提示，当前回执以 `evidenceProgress` 为准。成功交付前 `checkStatus {taskId,fullOnly:true}` 只返回所有 `full` 回执是否有效及缺失 ID。正式 `report` 统一核验全部交付证据。

修订冻结配方时，责任开发先 `yieldForSchedule`，主控再 `reviseSchedule {taskId,allowCheckRevision:true,reason}` 授权当前版本。责任开发用 `registerChecks {taskId,replace:true,reason,checks}` 登记完整的新配方。保留旧回执和版本审计，配方变化或被移除的检查回执失效。红配方变化时须恢复原取红实现，未变化且有效的红证据可继续使用。新配方继续覆盖冻结的 AC、`testWrites` 和独立探针。单次检查可在配方中声明 `resources`，持有资源的检查结束后释放，设备、端口和共享产物的冲突按作业协调。

开发检查尚待首次登记时，同一授权流程允许已停写的原开发完成登记。准备阶段超时且原票有可复用的等价检查历史时，诊断优先给出带 `preparationJobId` 的授权命令。其回执提供只调整超时预算的 `registerChecks` 参数。直接向 `reviseSchedule` 传 `verification` 会返回 `unsupported`。

`inspect`、`diagnoseTask` 与工作台票详情展示 `waitTimings`。前置、资源／范围及成员计时采用队列中程序实际观察的首要阻塞，`checkQueueMs` 按作业汇总，可与其他作业重叠。

`insertSchedule {taskId,after,reason}` 只修改 queued 票的依赖和调度版本，保留源文件、写集和已有基线。需要移除前置时确认业务不再依赖该结果；保留的 verified 边不能绕过证据门槛。已确认静默的 assigned 票可限量调整读集/前置或释放，正在运行、遥测不明、有排队输入或未完检查时不允许。

简例：原票已有 `AC-1`、写集和测试归属，主控提交下面的结构，不必改 Markdown：

```json
{
  "requirementId": "USER-APPROVAL-ID",
  "sources": {"spec":"spec.md","ticketsDir":"issues","attempts":"planned-attempts.md"},
  "tickets": [{
    "key":"R35-01","developerId":"ROLE-ID","writes":"from-ticket","reads":"from-ticket",
    "verification":{"checks":[
      {"id":"focus","stage":"green","argv":["node","verify.cjs"],"inputs":["verify.cjs","test/feature.test.cjs"],"covers":["AC-1"],"deriveRed":true,"redExpectedExit":1,"redExpectedOutput":"AssertionError: expected behavior"},
      {"id":"complete","stage":"full","argv":["node","verify.cjs","full"],"inputs":["verify.cjs","test/feature.test.cjs"],"covers":["AC-1"]},
      {"id":"probe","stage":"independent","argv":["node","probe.cjs"],"inputs":["probe.cjs"],"covers":["AC-1"],"timeoutMs":15000}
    ]}
  }]
}
```

- **red / green**：argv 按顺序比，inputs 按规范化集合比，covers 按集合比。预检列出不同字段。缺少配对 red 时，可从已声明的 `redExpectedOutput` 或 `failureOutput` 派生预期非零退出的红检查；也可用 `deriveRed:true` 显式请求。没有真实断言信号就拒绝派生。仍需执行并观察断言失败；不会自动改源码来制造红。
- **full**：开发的 AC 验证。多条 full 可以分摊覆盖，但并集必须覆盖所有 AC。
- **regression**：开发的额外回归门，`covers:[]`。可运行 Playwright 整文件或整个测试套件；整套时列出所有测试文件，使执行范围与冻结输入一致。无退出成功的回执不能交付；回归回执不能冒充 AC 或三维证据。
- **independent / controller**：主控独立验收或收口短探针，最多 60000ms，不能跑浏览器或全量测试。高风险票仍须独立审查。

浏览器阶段允许表也由 `schema {"command":"previewPlan"}` / `schema {"command":"dispatchPlan"}` 的 `browserChecks.stages` 返回：

| 阶段 | 浏览器命令 | 范围与 covers |
| --- | --- | --- |
| red | 允许，由开发运行 | 一个已声明文件和完整标题；inputs 包含文件，covers 包含该用例的 browserE2E.covers。 |
| green | 允许，由开发运行 | 同 red；与配对 red 的 argv、inputs、covers 同键。 |
| full | 允许，由开发运行 | 同一具名用例绑定；每条 browserE2E 至少有一个匹配的 full。 |
| regression | 允许，由开发运行 | 显式列出冻结的整文件，不加 --grep；covers 必须为 []，不替代 AC 证据。 |
| independent / controller / batch | 不允许 | 浏览器检查交责任开发；主控只运行低负载短探针。 |

red、green、full 的 covers **不要求与 browserE2E.covers 完全相等**，可以额外包含本票 AC；漏掉用例 AC 时，预检报 `.covers` 和“covers 不一致”，回显两边的 covers。缺失冻结文件报 `.inputs`。只有命令本身不同才报 `.argv`，消息完整保留“收到 argv”和“期望 argv”的 JSON 值。

比较前会对直接 Playwright CLI 参数字符串化并 trim，统一路径分隔符及语义等价的正则转义。不会再次 JSON 解码，也不会把匹配字面反斜杠的正则当作空白字符正则。已入库的测试无需在 red 与 green 之间修改：基线实现先真实断言失败，再只改实现，通过 green 和 full。若现有实现已经通过该用例，则不能伪造 red，仍需选择能证明未实现行为的真实断言。

`lingflow_connect` 的 `effective` 表示当前真实会话已绑定且角色已开启；`deliveryBlocker` 另报是否离线、忙或处于恢复。派发 `accepted` 表示登记成功，`runnable` 和 `blockedBy` 表示即时可执行性；`deliveredAt` 只在真实送达回执或成员读到原任务后写入。

## 迁移改动

- F1：支持 issues 目录、文件数组及聚合票面，按 H1 绑定冻结原文件。
- F2：结构化汇报独立违规；schema 提供字段形状，未知字段警告。
- F3：增加独立 regression 阶段，保留 full 的 AC 覆盖门槛。
- F4：票根浏览器声明显式归并，也可从 Hive 的具名用例派生。
- F5：公开红绿配对键，指出差异字段；支持带失败断言的 red 派生。
- F6：主控探针明确上限和实际值；全量测试与浏览器仍交开发。
- F7：从原票派生范围与前置，回显差异和未决路径，不猜条件授权。
- F8：绑定有效性和送达分开；离线可登记，不冒报已投递。
