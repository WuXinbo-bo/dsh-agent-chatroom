# Meta-Code 来源与修改记录

更新：2026-12-10。许可：Apache-2.0，见本目录 `LICENSE`、`NOTICE`。

## 自然群聊接续与工程闭环（2026-12-11，实施中）

停止回执补齐：本地共享 `groupMessageReceipts.ts` 从已持久化的 cancelled 交流结果投影“已停止”，覆盖可选发言被退休和私有接收尚未完成的窗口；已完成的公开答案、未被选择的成员和冻结历史保持各自事实。前端和历史冻结继续共用这一投影，不增加消息正文或修改调度。该文件为既有本地模块，无上游原文hash变更。

进阶语义接收：本地 `groupReceptionPrompt.ts` 承接协议5接收输入，按真实交流分别判断阅读机会、本人贡献和操作许可；陈述式补充/纠正仍可邀请成员判断，明确背景与收束仍可沉默，不按关键词或固定话题路由。`groupChat.ts` 仅选择新提示入口，旧协议提示保留；`teamWork.ts` 不将刚建立的接收工作项自身空问题/运行状态当作会话意图，历史控制事实继续提供。`groupMemberPrompt.ts` 按当前价值判断接话及quiet，保留必要责任、协作和并发。原文来源hash不变，teamWork适配hash更新；本地新模块不列为上游原文。实测及未解决自然度边界见 natural-chat-advanced-r39.md。

进阶输入与讨论收束：schema5 的 teamWork/groupChat 按实际回合组装来源，私有接收只保留一份用户原话及责任事实，不携带工程资源合同或把路由项当用户待办；正式成员仍收到真实依赖、能力与工程合同。groupMemberPrompt 去除当前任务和成员名单的重复表达，保留协作/quiet。groupDialogue 允许没有未完成贡献、计划或问题的纯准备讨论正常收束，保留 holdPlans 与执行门禁；真实等待及旧协议不变。来源原文hash保持，本地适配hash按实际代码更新。

流式刷新后续调整：`src/workflow/eventRefresh.ts` 对已由运行时合并的正文通知采用立即首读、按上次读取起点限制频率，去掉每批正文额外80ms等待；仍单timer、单在途、保留尾批，静止时不轮询。状态事件继续原合并窗口。固定原文hash不变，更新本地适配hash；确定性时序检查与正式宿主观察分开记录，不把计时器差值当整机延迟改善。

在产品第三版上使用新持久协议5；旧1–4记录保留原语义，不自动补造贡献或执行。

- 新建本地领域模块 `groupContributions.ts`、`groupCapabilities.ts`、`groupWorkRevisions.ts`，以及展示投影 `teamWorkItemLabel.ts`；这些不列为上游原文。
- `groupParticipationTypes`、`groupResponseObligations`、`groupParticipation`、`teamWork`：完整贡献、本人责任聚合、后续阶段真实依赖、明确开始门禁和局部恢复；复用原工作项及原生调用，不增加执行器。
- `teamPolicy`、`teamWorkRequests`：能力事实由适配器同一工具谓词导出，计划声明needs并检查；原授权不升权。新工作显式replaces关联被替代结果，保留历史与真实证据。
- `groupExecutionContract`、`teamWorkDispatch`：四态工程结果；成功与失败工具证据分开，诚实受阻不再等同格式失败；保留独立验收及未知副作用保护。
- `teamTurnReceipt`、`collaborationTimeline`、`messageReceiptModel`、`TeamActivityBar`：多阶段未结束不误报完成，终结受阻不残留运行态；被新版本替代的实际结果继续可读；未恢复已撤销的统一活动栏。
- 本地 `groupChat`、`groupDialogue`、`groupDialogueControl`、`groupDialogueTypes`：接收贡献阶段、自然接话与必需工作共存、控制接回原账本、失败结果作为修复材料；没有新增场景枚举、人数或默认轮次。
- 本地 `groupMemberPrompt.ts`：公开成员输入独立于私有接收/协议修正，按已登记贡献区分普通发言、工程安排与实际执行；突出本条用户约定、保留真实来源和可选参与，工程回合沿用完整权限及验收合同。`teamWork.ts` 的协议5普通发言不重复插入完整目标与项目资源说明，原工程和旧协议上下文保留；适配器明确显示称呼属于 AI 成员，不能据此编造生活履历。自然度和事实诚实仍须真实语义验收，不能据提示文本宣称已保证。

原文revision/sha256/bytes保持不变。新增受控证据覆盖“建议→互评”、后续阶段等待开始及单独重试、“实现成功→验收受阻→只补验收→测试失败→修复→独立复验”。这不是模型自然理解或真实工程验收的替代；最终状态见完整计划和本轮验收记录。

主基准提交为 `a185b7bd7e7ec1819093df32f36ee8cbd82053dd`。`metacode-source.json` 记录 189 个来源文件，其中正式联网和本人执行交接相关模块选择性更新到 `39ba3c5`，请求接收、个人责任及群聊生命周期相关模块更新到 `2e1cab175e5062818bcb48706a6ffd70fdaa602a`；各文件 `revision` 指定其固定 Git 原文。`sha256`/`bytes` 始终描述对应提交的原文；`adaptedSha256` 和 `adaptation` 另记本仓库的改动。147 个文件保持原文，42 个有下列适配（含下文通用对话迭代）。基线已有的权限能力改动不在本轮还原，也不冒称上游原文。

| 来源文件 | 相对固定提交的修改及用途 |
|---|---|
| `server/index.ts` | 仅作来源装配断言参考，保留基线的能力状态与权限接线快照；不进入扩展执行包 |
| `server/providers/teamPolicy.ts` | 能力状态、逐权限支持及执行策略验证；DSH 注册真实 native 执行策略，不能通过连接检查自动获得工具授权 |
| `server/providers/memberAdmission.ts` | 成员选项增加 team capability 合同 |
| `server/tasks/collaborationTypes.ts` | 成员和快照增加 team capability 合同 |
| `server/tasks/teamActivity.ts` | 通过 `requireTeamCapability` 校验活动成员权限 |
| `src/providers/types.ts` | Provider 快照增加 team capability 合同 |
| `src/collaboration/MemberConfigurationForm.tsx` | 不支持的权限显示原因，保留配置和验证流程 |
| `server/runtime/types.ts` | 只保留群聊所需运行身份声明；原文哈希与保留声明清单均保留 |
| `server/plugins/orchestration/readDependencies.ts` | 只保留 `WorkflowReadEvidence` 类型，不迁入无关 CLI 观察器 |
| `server/workbench/types.ts` | 提取 Message/Session/Workspace 等所需合同，避免引入无关 IDE、账号和启动器 |
| `src/collaboration/TaskCollaborationPanel.tsx` | DSH 容器保持群视图可见，原生会话导航不改变群输入模式，并接成员移除回调；新增可选左栏、统一成员及用户头像和成员变化回调；原配置表单放入支持焦点循环、Esc 与焦点恢复的抽屉；复制失败返回真实状态 |
| `src/collaboration/TaskGroupTimeline.tsx` | 作者、收件人和回执复用头像；用户操作与回执同排；按用户要求撤销稳定活动栏及运行中条目过滤，恢复原时间线工作与成员状态展示 |
| `src/collaboration/GroupWork.tsx` | 通过原有 showFilters=false 关闭群聊工作记录的搜索/筛选工具栏；保留折叠、错误与原活动渲染链 |
| `src/collaboration/TaskGroupComposer.tsx` | 提及和收件人选择复用成员头像；去掉重复“提及”标签，默认公开收件人预览增加宿主样式标记；不改变投递语义 |
| `src/collaboration/GroupReplyActions.tsx` | 复制成功后短暂显示勾选反馈；等待异步结果、处理失败并在卸载时清理计时器 |
| `src/collaboration/TeamActivityBar.tsx` | 侧栏活动状态增加可访问名称；原“按结论交付”操作增加图标与文字容器，收起时只保留图标 |
| `server/tasks/collaborationRoutes.ts` | 保留基线 capability 快照；成员最新结果、引用选段接到已有 `presentMessage` 钩子，版本仍标识原始结果；各自/一人回答投递保留 queue/steer 模式，避免固定覆盖成 queue |
| `server/tasks/roomDelivery.ts` | 显式 steer 优先于尚未投递的普通消息，可投递给忙碌成员；一人回答优先空闲成员，全忙时只选一位；保留回执、版本、代次、重试与普通消息队列；unknown 获得明确负结果后核对更新，不重放 |
| `server/engines/turnLifecycle.ts` | DSH 的 turn/start 先于该回合用户输入；仅在当前与下一输入的稳定 run ID 证明边界时，将下一回合事件从当前回执区间排除；没有新输入身份的接续仍保持待核对，不放宽完成门禁 |
| `server/tasks/groupParticipationPrompt.ts` | 新版 admission 使用来源协议；只有旧历史继续附活动快照和 control 提示，保留结构化交接 |
| `server/tasks/groupConversationLifecycle.ts` | 新版 admission 沿用来源个人责任生命周期；仅旧历史保留此前活动 control 优先判断 |
| `server/tasks/teamWork.ts` | 保留内部 JSON 不公开及旧历史 control 结构化交接；新 admission 直接使用来源合同 |
| `src/collaboration/messageReceiptModel.ts` | 新版个人责任与精确回合回执；仅背景仍须实际 `providedTo` 才显示已收到，避免把发布误当投递 |
| `scripts/test-group-message-details.mjs` | 沿用 DSH 已接入的气泡下操作与回执同排布局 |
| `scripts/test-group-work.mjs` | 保留内部成员栏；撤销稳定活动栏断言，恢复原时间线工作与审批入口断言；本轮未运行测试 |
| `scripts/test-team-work-continuity.mjs` | 旧 coordinator fixture 显式使用旧投递协议，新版自动群聊由来源个人责任 suite 验证 |

本轮另原样迁入 `src/styles.css` 与 `src/design/conversation.css`。构建时仅选取工作活动、回复、工具、文件、差异及 Markdown 等相关规则，再加入插件作用域；未修改来源 CSS 文件。来源 JavaScript 中的 storage key、SSE、worker URL、portal 容器通过 `scripts/build.mjs` 在构建时接到 DSH。

UI 细调位于宿主 `src/client/group-polish.css`，包括内部左栏、输入区反馈、回复操作对齐和窄分栏样式。该文件补入同一固定提交 `src/design/task-navigation.css` 的三条 `.action-menu-popup` 基础规则，并调整作用域、行高和逻辑方向，修复已迁入 ActionMenu 缺失定位样式的问题。十个本地生成头像及其提示、处理记录见 `src/client/assets/avatars`。界面与隔离验收记录见 「UI 调整记录」。

宿主实现和接口适配位于 `src/bridge/dsh`、`src/host`、`src/client`，不属于“上游原文”；对应测试在 `tests`。本轮新增 canonical event/流式展示、原生导航、公共显示过滤和来源组件样式；官方 post-tool 独立上下文提供 native call ID，既不改原始输出也不放宽来源证据门禁。长 cwd 下的状态标签防压缩放在宿主样式中。详细行为与验收边界见 「修复记录」。

权限迭代另迁入 `server/engines/sharedReplyTools.ts`，正式回复 web 能力与保存的工程权限分离。MemberConfigurationForm 提示正式联网与工程授权的区别，DSH policy 注册 none/read/write 真实边界；来源权限/交接逻辑保留，原文及本地适配分别核验。会话存在、命名、代次目录和只读历史是 DSH 宿主集成，详见 「本轮记录」。

请求责任迭代原样新增 `groupRequestAdmission.ts`、`teamTurnReceipt.ts`、`sharedReplyEvidence.ts`、个人责任行为脚本及旧历史 fixture。DSH 保持原生桥接，不迁入来源 CLI transport。范围和真实证据见「责任迁移记录」。

2026-12-10 按用户要求回退稳定活动栏：删除本地 `GroupActivityBar.tsx`，恢复活动栏前的时间线、快照读取顺序与宿主样式；保留新版个人责任、精确回执、既有头像与布局。未改调度规则或用户会话。原实施记录标注为已回退，问题分析见「双成员辩论阻塞」。

## 通用群聊机制重构（2026-12-10）

按用户批准方案，新公开自动、讨论和交付消息使用 schemaVersion=3。首次语义接收与实际答复合并；其余成员直接回应或选择不补充，不再使用旧场景枚举、固定发言仲裁和逐条私有复核。旧版持久化消息继续使用原协议，不自动升级或重放。

新建的 DSH 领域模块为 `server/tasks/groupDialogueTypes.ts`、`groupDialoguePrompt.ts`、`groupDialogue.ts`、`groupDialogueControl.ts`，行为回归为 `scripts/test-generic-dialogue.mjs`；它们是本地新增实现，不冒称 Meta-Code 原文。任务、工具、原生会话、权限、独立证据与持久化仍使用迁入的 TeamWork 执行链。

本轮适配的来源文件及逐项用途：

| 来源文件 | 本轮适配 |
|---|---|
| `server/tasks/collaborationRoutes.ts` | 新公开自动/讨论/交付入口统一启用版本化通用对话；保留显式私聊、each/one 与仅发布链路 |
| `server/tasks/collaborationTimeline.ts` | 通用对话的真实公开正文与工作验收分离，未通过工程交接的正文可读但不充当完成证据 |
| `server/tasks/conversationDecision.ts` | 新增通用历史协作快照类型；旧场景决策仅供旧协议历史运行 |
| `server/tasks/conversationRouting.ts` | 新消息初始化通用对话，跨消息控制复用同一持久化事务；旧记录维持原协议 |
| `server/tasks/groupExecutionContract.ts` | 版本3继续复用既有权限、工具证据、独立工程验收与副作用重放保护 |
| `server/tasks/groupParticipation.ts` | 版本3接到通用生命周期；新消息仅关闭可选续聊，编辑仍使旧代次失效 |
| `server/tasks/groupParticipationTypes.ts` | 版本3通用状态与直接接话/纠正/检查点元数据合同 |
| `server/tasks/groupResponseObligations.ts` | 版本3个人责任按真实正文、实际调查与执行证据判定；受阻与交接失效不充当完成 |
| `server/tasks/teamPermissions.ts` | 通用消息接收与限制说明保持无工具；正式回应保留真实联网能力 |
| `server/tasks/teamWork.ts` | 通用语义入口绕开旧场景分类和活动提示，完整保留用户目标、不套用旧关键词删除；统一工作项、计划交接、提示与安全重试；保留旧协议 |
| `server/tasks/teamWorkDispatch.ts` | 版本3接入原生并发派发、独立快照与精确回执；权限限制交回模型说明，实际工程未验收正文保留且不重放 |
| `server/tasks/teamWorkRequests.ts` | 通用重复协作只限制同时未收束工作项，已完成历史不耗尽待办容量 |
| `src/collaboration/TaskCollaborationPanel.tsx` | 保留既有UI适配，成员状态按实际群聊工作投影；模型技术失败提供可关闭通知、记录与受保护重试 |
| `src/collaboration/messageReceiptModel.ts` | 通用对话按确切责任与公开回执区分失败/已回复/无需回复，不用原生completed冒充群聊成功 |
| `src/collaboration/teamActivityPresentation.ts` | 从活动与消息协作统一定位成员真实待办、执行和受阻；原生completed不再独立显示群任务完成 |

模型回执兼容两种明确责任字段层级；仅规范化模型实际声明，不靠场景关键词补造意图。后续成员重复的用户控制字段没有授权效力，忽略这些声明并保留本人正文，避免因无效元数据吞掉真实回答。通用计划与个人责任关联同一工作项，独立快照和真实证据门禁保留。

最终实测后补充：已有计划步骤的后续回执不能替换在行计划，重复附带计划不再使本人完成失败；有真实正文时误附的 pass/defer 不把它当沉默。接收安排与实际步骤提示分别说明阶段，个人责任只由关联的实际回复收齐。

实现计划、验收与未覆盖边界见 「重构计划」 和 「验收记录」。

## 重复核验与迁入

在 DSH 仓库根目录运行：

```sh
npm run verify:sources
METACODE_SOURCE=/path/to/Meta-Code npm run verify:sources
```

第一条验证所有迁入文件的预期哈希；第二条同时用 `git show` 验证固定提交原文。2026-12-10 两项均通过。来源仓库当前 HEAD 可以向前推进，不会改变核验对象。

`scripts/import-metacode.mjs` 从固定提交读取内容和依赖闭包，包含两份新增 CSS；不会误读来源工作区的新提交或未提交编辑。已有文件时默认拒绝覆盖。它导入的是上游来源，不能拿一次重新导入替代本表中的适配；不要在现有扩展上使用 `--overwrite`。`scripts/complete-contracts.mjs` 对所需类型声明的提取另记原文与适配哈希。

修改迁入文件后，应审查与固定提交的差异，同步本记录和 `adaptedSha256`，再运行来源核验、相关测试和构建。不得通过改写原文哈希掩盖适配。

## 性能迭代（2026-12-10）

不迁入来源仓库未固定的新行为。`collaborationRoutes.ts` 新增组合读取、成员范围保存与可选异步唤醒；`useTaskCollaboration.ts` 增加有上限的展示缓存并限定刷新事件；`realtimeCoordinator.ts` 仅在有可见订阅者时连接，沿用既有回放与断线核对。原文 sha256/bytes/revision 保持原样，适配哈希已同步。

宿主 CJS 按需分块、独立资源、共享读取、原生事件增量投影、分批恢复位于 DSH 适配层。没有删除功能或恢复已撤销的统一活动显示。验证与限制见 「性能记录」。

## 第三版群聊逻辑（2026-12-10）

产品第三版使用持久化 schemaVersion=4，旧 v3 保留原行为。新增 DSH 领域文件 server/tasks/groupChat.ts、groupChatProtocol.ts 与受控集成脚本 scripts/test-group-chat-v3.mjs，均是本地实现，不列为上游原文。

- collaborationRoutes / conversationRouting：新入口显式开关；私有语义接收与真实成员公开回应分离，宿主校验界面收件范围。
- groupParticipationTypes / groupParticipation / groupResponseObligations：版本化路由、内部修正、增量接话；继续沿用本人责任和调查/执行证据。
- teamWork / teamWorkDispatch：内部接收和协议修正无公开正文、无工具；实际步骤沿用原生投递、权限、依赖和预算。准备门禁允许成员讨论，正式工作等待用户开始。
- teamWorkRequests：已登记计划步骤即使获得成员展示元数据，也保持稳定 key 去重；版本4复用通用未完成工作容量规则。
- teamWorkControl / messageReceiptModel：实际非空公开正文才算回复，内部接收者不获得成员回复回执；未被点名成员显示无需回复。
- TaskCollaborationPanel：新版本技术调用故障沿用原通知/安全重试入口；未恢复用户已要求撤销的统一活动栏。

groupDialogue / groupDialogueTypes 继续复用通用计划、重复、跨消息控制和执行链。有效正文不被附带协议错误吞掉，原提案仅能经一次无公开发言的私有修正后通过原验证；无效提案不会先执行。原始来源哈希、提交、许可保持不变，适配哈希单独核验。阶段结果见 「第三版计划」，真实模型和 GUI 验证另记录。

最终联调追加：groupParticipationTypes 的本人责任增加实际任务、成员成果依赖和等待用户开始条件；groupResponseObligations 将它们接到既有工作项，groupDialogue 的准备/恢复门禁统一核对本人等待和真实前置结果。宿主 member-context 的内部回合使用全群接收身份，公开成员回合保留本人身份。groupChat 规范化恢复控制的附加约定，私有控制修正不生成新计划，开始消息不重复公开派发。以上不改原文哈希；189 份来源/38 份适配固定提交核验通过。66 项插件测试、18 组行为脚本与真实宿主 GUI 记录见 「第三版验收」。

## 回复展示细化（2026-12-10）

用户消息下的操作和成员头像回执合为同一显隐行，窄屏保留原更多菜单。新协议正式发言接入展示专用 preview，逐批显示真实正文，最终结果复用同一 replyKey；预览不进入公开上下文、责任完成或正式结果。`collaborationTimeline`、`collaborationPresentation`、类型合同、`timelineModel`、`TaskGroupTimeline`、`GroupMessageMeta` 和 `GroupWork` 的适配哈希已单独登记。新增本地展示模块 `groupReplyPreview.ts` 和 `useReplyReveal.ts`，前者隐藏流式内部控制标签，后者处理字素动画、历史直接显示和减少动态效果偏好，不属于上游原文。

## 完整贡献的用户调整与正式加载（2026-12-11）

本批在协议5现有贡献账本上增加用户来源的待做贡献调整。新增本地领域模块 `groupContributionControl.ts`，不冒充上游原文：`revise.changes` 引用真实贡献，取消或改派尚未提交的阶段；完成结果保留原作者，替代阶段有新身份和关联，后续依赖指向替代贡献。已经提交或结果未知的操作仍须先核对原生身份，不能通过改派重放。

`groupDialogueControl.ts` 沿用复制后提交的事务，同批控制对照事务开始时的修订号；`groupDialogue.ts`、`groupDialoguePrompt.ts` 与 `groupChat.ts` 在接收和内部修正中复用完整控制合同，区分具体贡献调整、整体责任撤回和计划修订。无历史协作的简单问候不额外附控制说明。`groupParticipationTypes.ts` 增加明确撤回贡献的记录，原文哈希保持不变。

`messageReceiptModel.ts` 从本人全部贡献投影等待用户、等待前提和后续待办；受阻请求不再默认残留排队，已有真实正文继续保留。没有恢复统一活动栏，也没有由错误码生成成员正文。宿主 `service.ts` 用 caller-relative `createRequire` 加载 CommonJS Express，与官方热加载边界兼容。

真实验收曾暴露两类失败：缺少具体阶段修改合同，以及官方前端模块服务缓存旧插件来源路径。后者通过正常停止/启动服务完成来源切换，未修改官方安装包。等待中的真实责任在重启后仍保留，仅在用户明确继续后接续。失败样本与边界见 「本轮实施证据」。

## 工程交接、完成归属与安全接续（2026-12-11）

真实工程链暴露的共同缺口是发言、计划执行、本人责任和验收结果没有使用同一关联，而不是模型正文没有显示。`groupResponseObligations.applyResponseExecution` 提取原 `teamWork` 的关联操作，计划路径与直接 requests 共用它；实现和独立验收挂回原贡献，不另造重复责任。`groupDialogue` 恢复早期协议5已登记的计划关联时复用原工作身份，不重建或重放工具。

`groupDialogueControl` 在协议5区分修改与启动：revise/cancel-responses 保留原等待或暂停；需要立刻开始由同批 resume 表达。纯控制消息没有自己的空等待。协议4及以前保留原行为。`conversationDecision` 的历史协作投影类型直接引用实际 `dialogueContext`，避免手写类型遗漏本人责任。

`groupExecutionContract` 接受 result 内布尔 done 这一无授权意义的完成元数据，四态、验收条件、真实工具和产物验证保持原门禁。`teamWorkDispatch` 对原生已完成但格式拒收的结果安排一次已有私有修正：只核对原结果和原工具身份，没有工具，不公开新正文、不追加计划。用户继续后，可修正原结果或恢复已明确失败且从未交接执行的发言；真实执行与未知原生结果仍受原防重放规则约束。过时的活动错误不继续阻塞新交接，旧正文、失败记录与修正记录保留。

DSH 能力适配区分当前可见工具与保存权限允许申请的 execute 资源；模型、计划检查和 guard 仍使用同一权限谓词，不将发言回合没有终端误报为成员永远不能执行，也不把读文件权限抬高为运行命令。

自然接收按公开作者、当前话语与未完成账本理解指代，继续已有贡献与独立新问题分开。曾试验“责任成员重叠就强制复核”，真实混合请求中该复核将正确初稿改成了重复阶段，因此已移除；不新增这类常驻模型调用或运行场景规则。来源原文的 sha256、bytes、revision 均保留，只更新实际适配哈希。真实失败和后续复验继续记录在实施报告，未据此宣称完整发布达标。

### 多目标上下文与工程结果接收

`groupDialogue.ts` 区分原生execute已经终结和结果合同尚未接收：前者退出运行态，后者保留blocked/resultPending，不能凭原生完成宣称验收通过。`groupContributions.ts` 对execute依赖核对对应已接受结果，缺少或被拒结果不会提前释放下游；实际接收的failed仍可作为后续诊断输入。

本地`groupChat.ts`将无工具私有结果修正缩减为结果对象，保留旧envelope兼容。仅在该接口将验收条件和工具证据的数字编号映射到原合同/原工具身份，随后执行原四态和证据门禁；越界、伪ID或失败工具冒充passed仍拒绝。证据提示使用短摘录，原始记录不删。`groupChatProtocol.ts`保证自动修正每来源一次；只有明确用户继续才可再次提出修正，不重放已完成工程工具。

DSH `member-context.ts`为公开回合提供本人成员另行接收的公开工作范围，排除私信和其他成员，不以另一个成员的连接身份解释用户指代。相关真实失败、后续复验及Host GUI未定性限制均记在实施报告。以上保留原文许可、固定提交和原始哈希，未将新DSH领域模块登记为上游原文。

### 自然输入控制与迟到终结（2026-12-11）

新增本地领域模块 `groupInputControl.ts`，只在既有回合记录用户来源和确切输入的中断，不新增执行器。`collaborationRoutes`、`teamWork`、`groupDialogueControl` 和 `groupResponseObligations` 将 steer、结束及本人回应撤回接到该身份；DSH `input-delivery`/`runtime` 依实际 claimed 请求取消，在途、尚未开始、已不存在三种情况分别核对，保留无关队列。`service` 按请求取消 preflight，并在成员终结事件重新watch对应群。

`teamActivityDispatch` 为尚未理解的新消息保留跨协作派发屏障，旧回执照常收集，控制生效后才继续业务。`groupDialogue` 和 `groupChat` 以撤回责任收束 cancelled，保留原生中断和完成证据；已被替代的旧交接问题不阻塞新尝试。`conversationDecision` 保存实际 inputMode，`groupChat`/`groupDialoguePrompt` 及跨消息快照分别提供发言、实际执行、责任与结果事实，模型仍自行理解自然请求，不用场景关键字决定控制。

`turnLifecycle` 新增只读 deliveryMissing 事实，不改变旧调用的unknown语义。协议5的 `teamWorkDispatch` 将精确原输入已结束但缺正式交付归为incomplete，接受迟到明确负回执并退出运行投影；结束后的取消回执不覆盖用户终态。原生reasoning不提升为公开答案或控制，实际execute无交付仍不重放、不触发下游验收。`TaskCollaborationPanel` 不把明确用户中断或被替代工作重新弹为技术故障。原文sha256/bytes/revision不变，适配哈希单独更新；真实首次失败、自然澄清后的复验及验收边界见实施报告。

### 分支历史与私有结果交付（2026-12-11）

新增本地领域模块 `groupMessageReceipts.ts`，从既有适配后的 `messageReceiptModel.ts` 提取纯投影；前端保留标签/文字并复用它，非新增上游原文。`collaborationTypes` 只增加可选只读历史回执，`conversationHistory`/`groupBranch` 冻结保留前缀中本人真实答案与无需回复事实，缺对应答案使用中性历史标签。冻结不保留执行身份，不借后续答案推断已回复，再次分支重新校验，remap同步逻辑成员身份。`TaskGroupTimeline` 显式传入历史标志，冻结历史不受当前成员运行状态影响。Meta-Code来源仍使用旧冻结方式，差异作为DSH必要适配记录。

本地 `groupChatProtocol` 的私有交付说明由接收及三种无工具修正共用；宿主 `member-context` 提供相同最终文本通道要求。`teamWorkDispatch` 仅对协议5确切原输入正常终结、缺交付的无工具内部回合复用一次现有校正预算。旧回合保留incomplete，新输入正式交付后才允许生效；不提升reasoning，不重试公开/execute或重放工具。新增历史/再次分支及两次缺交付停止的行为测试。来源原文hash/bytes/revision不变，仅更新实际适配hash；189文件/47适配核验通过。

### 流式刷新与订阅生命周期（2026-12-11）

新增来源适配 eventRefresh.ts：真实正文使用80ms合并，普通状态保留原450ms；共享同一个timer及在途读取，保留尾批。useTaskCollaboration.ts 仅对本群 session.changed 的 streaming=true 提前刷新，原版本/epoch/可见性校验不变。DSH runtime/service 提供可选正文预览元数据，包含预览转正式最后一次变化，不传正文token、不扫全历史。DSH本地 useReplyReveal.ts 将真实流式的装饰追齐预算设为80ms，整段首次揭示仍450ms。

realtimeCoordinator.ts 的订阅负责启动连接，最后订阅离开释放健康timer和连接，index.tsx 不再从入口直接启动/停止订阅实例。测试覆盖未调用入口start的懒加载订阅、隐藏/返回、卸载/重挂及慢读取合并。此生命周期改动本身不能解释所有热更新失败：第一次应用后旧页仍曾过时，后续临时诊断版及移除诊断的正式版恢复实时正文；不得宣称热更新根因已完全确认。诊断代码未提交。

189份来源/48项适配核验通过；只更新adaptedSha256，原文hash、bytes、revision不变。真实测量及失败见实施报告和natural-chat-stream-latency.json。

### 可选提醒、控制引用和预算事实（2026-12-11）

`groupChat.ts`、`groupParticipationTypes.ts` 按真实已读contextEvidence合并未读公开结果，必需工作不丢掉同伴新消息；空收件人可以表示无需公开回应，空controls不等于有控制。可选提醒显式区分用户首次邀请与成员新消息；本地DSH `member-context.ts` 同步保留可选性，不把阅读提醒变成必须完成的发言任务。没有增添场景关键字、固定轮数或新的模型判断层，真实自由聊天仍有预算暂停，未称其自然收束已通过。

本地领域 `groupDialogue.ts`、`groupDialogueControl.ts`、`groupChat.ts` 明确协作/责任/贡献身份域。协议5控制只接受真实历史协作引用；错误引用或过期版本先按当前快照走既有一次无工具私有修正，不将无法解析的ID公开解释成旧任务结束，也不将局部引用自动扩大为全群恢复。旧协议保留原行为。`teamWork.ts` 不再向每次公开贡献重复附入整份接收控制快照。预算耗尽持久记录暂停，迟到正文不会覆盖成成功；明确用户继续才拓展原交流预算。

本地宿主 `events.ts`、`service.ts`、`index.ts` 在停止开始时关闭事件流，dispose后拒绝订阅和发布，早于异步原生资源清理。原生chunk共享桥没有改动。临时诊断均已移除，仅提交正式实现和退休publisher测试。

189份来源原文许可、revision、sha256、bytes保持原样，实际适配hash单独更新。新增真实自然语言驱动不含凭据，完整运行记录留仓库外；聚合证据和失败分母见 `docs/parity/natural-chat-release-observations.json` 与实施报告第八批。不能以局部控制4/4或离线通过宣称最终9.2；首次语义接收漏后续阶段、自然度、完整热更新与性能边界继续保留。

### 完整责任的阶段表达（2026-12-11）

`groupChat.ts` 将协议5新责任的接收提示改为阶段优先：一次贡献一阶段，用户已约定但尚待确认的工作同时登记。修正此前先写当前任务、复杂时才补阶段造成的遗漏倾向；没有新增接收调用或运行时场景规则。宿主仍兼容旧无stages记录，原文与持久格式不变。四种新表达8组、原失败措辞4组和普通问候2组的真实观察分别保留，原失败不覆盖；自然接话收束仍未完成，详见实施证据第九批。

### 公开材料和工作事实投影（2026-12-11）

`teamWork.ts` 共用本次公开结果的预算和来源选择；`teamWorkDispatch.ts` 将实际已呈现的输入/结果身份交给 `teamHandoff.ts`，在共享历史预算前去重，避免同一正文重复。旧协议与独立快照语义保持，未呈现历史仍可进入共享资料。`groupChat.ts` 与 `teamWork.ts` 不再把可选阅读提醒投影为已接受待办，回应候选身份与责任分开。无新增模型调用或场景模板。v3行为脚本验证正文、来源与未投影资料；原文hash/revision/bytes保留，新增teamHandoff适配共189文件/49项。真实观察与未通过自由聊天见第十批，不以去重声称自然度问题根治。

### 逐项用户等待与控制范围（2026-12-11）

本地 groupDialogue / groupDialogueControl / groupContributionControl 在原控制事务内解析真实协作、责任和贡献身份，pause/resume保留精确范围。局部继续先保存其他等待，再释放所选项；前置依赖不自动获准，已在途结果照常保存。reply-only失败恢复也可限定原贡献，真实执行与未知结果仍保留原防重放。

ParticipationItem.userGate为可选的当前用户派发决定，原awaitUser保留来源含义。缺字段时按旧holdPlans语义读取，旧已恢复贡献不会重新锁住。groupContributions提供同一等待谓词，派发、跨消息快照和共享回执投影共同使用；没有另建调度器。groupChat后续按先匹配既有工作、再登记完整新责任及条件、最后确定回应范围的顺序理解消息，没有关键词路由、场景规则或新增模型调用。

首批真实自然序列仅1/4完整通过，重复登记及漏记后续阶段全部保留；不能用受控通过宣称语义理解已经全面通过。189份来源原文hash/bytes/revision不变，仅更新49项中的实际适配hash。真实证据和边界见实施报告第十一批。

成功控制统一保存最新用户原话，协议4/5的公开贡献与原有协议3一样投影steering，在本回合已接收范围内遵守调整，不重做整条原消息或放行其他等待。真实r14/r15/r16观察与原失败分母保留。

DSH本地member-context在群聊专属assembly用multichat:policy替换原生team:policy，定义成员发言身份和职责，可选阅读允许沉默，继续移除独立调度工具。实际原生记录和新增SystemPrompt集成测试证明required team:identity会在请求前刷新时恢复，因此不使用仅过滤该字段的无效方案；保留其技术来源，由群聊系统策略明确其不赋予群内组织/代答职责。此前运行上下文中的重复lead说明删除，不改宿主依赖、其他插件或全局配置。此项为DSH桥接调整，不改变固定来源数量、原文hash或许可，不宣称已解释全部自然度问题。

### 自然群聊第十二批：已结清历史退出调度与真实流式接续

`teamActivityDispatch.ts` 在交流及活动进入调度前排除已完成、无在途邀请、无运行贡献且无待应用决策/控制的记录。历史仍保留供阅读、引用和控制理解；迟到原生回执、取消期间未结清工作与待应用控制仍进入原有链路。没有新增缓存、数据库、执行器或业务场景规则。120条历史后的新自然消息可正常进入私有接收；原35组v3以及完整18组来源回归保留取消、接续和迟到结果检查。原文hash/bytes/revision不变，只更新实际适配hash。

DSH本地新增 `useReplyReveal.ts` 直接显示已经合并的真实流增量，并记住该回复已进入流式；预览转正式正文不重新排队装饰动画。首次整段到达仍保留450ms字素揭示，历史、替换修订与减少动态效果语义保持。该本地文件没有伪造上游原文条目。生产构建、真实长群接续和性能观察及全部未达标边界记录于实施报告第十二批。

### 自然群聊第十三批：首次邀请与持续参与范围

DSH本地groupChatAudience供新协议调度、成员事实及共享回执使用；GroupParticipation.routing的可选followupMembers保存已接受的后续参与范围，缺字段继续旧members语义。groupChat新接收将初次邀请、本人责任与后续开放分别保存，有责任不再自动关闭自然接话，显式关闭不能被成员邀请覆盖。groupResponseObligations替换成员时映射同一范围而保留新记录首次邀请历史。groupMessageReceipts同步使用统一范围。原文revision/hash/bytes未改，189文件/49适配，实际适配hash单列；新本地helper不伪造原文项。

member-context群聊策略明确角色/称呼不产生现实亲历，不禁止明确虚构表达；只是事实边界接线，真实样本仍有虚构习惯口吻。受控36组、插件95项和实际r22–r26观察见第十三批报告。范围派发通过不表示接收必然正确或自然收束稳定，预算与错误样本全部保留。

### 自然群聊第十四批：本人成员的自发关注范围

DSH本地groupDialogue接受schema5本人的dialogue.quiet布尔意向；同一事务保存quietMembers并只取消本人成员未开始的optional提醒。groupChat后续提醒遵守本人意向，实际invite仍按原已接受范围通知；必需贡献、工程、控制与旧协议不因此改变。公开最后一句保留，不将正文“结束”关键词映射为状态，也不借pass免除责任。groupParticipationTypes新增可选本条交流字段，groupResponseObligations替换时不将个人意向传给另一身份。189份固定来源原文hash/bytes/revision保持，仅更新实际适配hash，49适配数量不变。真实三输入、受控38组与未解决事实边界见实施报告第十四批。

### 自然群聊第十五批：通知期限与在途读取

eventRefresh.ts将相对pendingDelay改为绝对pendingAt；读取期间已过期的尾批不在结束后重新等待80ms，未到期等待剩余时间。保留单timer、单在途、尾批及dispose语义，无新轮询或窗口缩短。原文revision/hash/bytes保持，只更新实际adaptedSha256，仍189来源/49适配。96项插件与正式构建加载通过；真实长群连续正文正常，但同口径p95 405ms仍未达200ms，不据受控期限测试宣称浏览器延迟达标。证据见实施报告第十五批。

### 自然群聊第十六批：可选贡献前提与回执归属

DSH本地groupChat为schema5私有接收增加可选invitations，依赖本次真实贡献key，转换到原optional工作项的after；没有新增任务执行器、模型判断层或场景模板。groupMessageReceipts按本人成员实际尝试和等待投影失败，不把整体失败传播给未调用的开放同伴；同一helper供GUI和历史冻结使用。新增受控依赖/可选退出及回执归属回归，评估脚本核对真实前置正文和实际投递时间。以上为本地新增模块，未伪造固定来源条目，189份原文与49项适配hash保持。实际失败、r29定向观察与工程复验边界见实施报告第十六批；最终能力与性能未声明通过。

### 自然群聊第十七批：阅读与责任分离，反馈接回原工程贡献

本地groupChat去全空接收样例，明确阅读机会、可选沉默、本人责任及followup的不同含义，不加宿主强制收件规则。ParticipationItem增加可选feedbackFor，仅记录真实反馈来源；groupDialogue及groupResponseObligations共用来源解析，合法修正接回原实现/验收贡献并清同源阻塞，已有真实执行或未知结果仍拒绝重放，旧缺字段不猜测。groupExecutionContract对schema5改为最多32项、每项600字、总4800字的合同预算；旧协议仍8项，逐项实际证据与独立验收不放宽。来源测试增加新9项合同、漏项、预算及旧兼容检查。189份原文revision/hash/bytes不变，50项实际适配hash单列；本地新增模块不伪造原文条目。40组v3及97插件/18上游通过，真实r29的3项自然语言失败与前端已执行却未交付的失败保留；新逻辑真实验收继续，未声明最终评分。

### 自然群聊第十八批：按实际回合提供一致的交付说明

DSH本地groupChat不再将普通正文免交接、可选quiet与必须提交工程result同时教给实际执行回合。执行按已接收合同及四态结果交付，保留本项范围内自主处理问题；reply回合不复制旧执行result，quiet只在后续交流开放时说明且并入唯一交接。接收通常将一次工作和紧随的结果说明视为同一贡献，有真实后续条件的阶段仍完整登记。未放宽解析、权限、证据或独立验收；没有新增运行字段、调度器或情景路由。189来源/50适配保持，原文hash及许可不变。本地模块不新增伪来源；真实r31复验另记，r30四次私有修正不被抹去。

### 自然群聊第十九批：界面刷新复用未变的持久执行状态

collaborationRoutes bootstrap与useTaskCollaboration以原revision/conversationEpoch协商已持有的conversation/activities；每次仍刷新成员、投影回执与恢复事实，改代次或持久修订返回完整状态。完整只读接口与不带新参数的旧客户端保留原行为。实际Meta-Code来源仍返回完整快照，此项单列DSH长期群流式负载适配，不假称上游已有。未删持久上下文、引入第二状态机、改变80ms窗口或调度权限。两份原适配文件更新实际adaptedSha256，固定原文revision/hash/bytes和许可不变，仍189来源/50适配。真实加载与性能在第十九批证据继续记录。

### 工作区导航集成：原生归属事件

realtimeCoordinator.ts 在既有固定事件清单注册 DSH native.directory.changed。宿主已在成员首次持久化、目录保存与代次变化发出此事件；原来只有订阅没有 EventSource listener，导致同页成员目录滞后。现在复用原可见连接与回放，不逐 token 读取目录，不改群聊调度。只更新此文件适配哈希和说明，固定原文及189来源/50适配数不变。原生工作区界面来源与变换另记在伴随包 upstream-workspace.json/NOTICE；真实失败及复验见 docs/parity/workspace-tree.md。

### 自然群聊第二十三批：原文与派生摘要的来源

DSH自有groupChat/groupMemberPrompt明确接收约定来自用户，普通成员先看真实原文，派生摘要不能增加用户要求。permission-policy按真实工具说明理解与媒介交付的区别，未改工具开放、保存权限、执行或验收。两份group模块是此前单列的DSH通用对话实现，不伪造为Meta-Code固定原文；本批未改固定来源文件，189来源/50适配及许可保持。真实接话/pass及仍未通过的语义结果见实施报告第二十三批；不将提示改动等同于模型已可靠遵循。

### 自然群聊第二十四批：成功控制与新回答分离

DSH自有groupDialogueControl在同一成功事务保存controlEffects：所属原任务、用户实际控制引用和受影响成员。controlEffects只供展示，不新增调度/恢复/授权路径；已处理controlsApplied仍不等于成功。groupChat/groupDialogue接受新提案时清除先前显示效果。共享groupMessageReceipts读取真实效果，分页未载原消息仍可显示；新任务的实际工作和答案优先，旧记录不猜补成功，分支冻结不继承控制关系。固定来源messageReceiptModel显示本次实际操作，GroupMessageMeta以关联标记区分原任务接续与本条新回答，普通头像点击仍进入原生记录。只更新这两份已有适配的实际hash与说明，189来源/50适配及原文revision/hash/bytes/许可保持。新增4项事务/回执回归与v3逐人接续断言；真实宿主与全部边界见natural-chat-control-receipts证据。

### DSH群聊停止与失败收尾

collaborationRoutes复用原applyTeamCommand与持久执行账本，提供不排在普通派发队列后的停止入口；roomDelivery保留精确取消请求并核对迟到原生结果。TaskCollaborationPanel/TaskGroupComposer/useTaskCollaboration使用该入口显示停止按钮和系统状态，不伪造成员正文。collaborationTypes仅增加取消来源标识，groupRunState为DSH新增共享投影，不伪造固定来源。DSH自有groupChat在原可选通知链中阻止失败/未知成员因同批消息反复重入；手动恢复仍走原责任和执行证据。DSH运行适配器使用现有outbox取消尚未提交的输入，限制局部供应商重试并保留失败事实。固定Meta-Code原文revision/hash/bytes及许可不变，实际适配hash更新；不宣称这些DSH差异已在上游实现。

### 进阶交流：空控制省略与稳定贡献身份

teamWork仅在协议5普通交流省略空的执行控制说明；真实问题、暂停、工程和旧协议仍保留原合同。更新该文件实际适配hash，189份固定来源/50份适配及原文revision/hash/bytes/许可不变。此前单列DSH自有groupMemberPrompt合并重复说明并保留协作及执行入口；groupDialogue在计划循环重命名前核对已有贡献的确切key，避免计划前缀隐藏重复创建或改派，明确替换和真实新协作仍经原合同校验。没有按任务文本或场景路由，也没有保留试验过的宽泛责任提案限制。原生系统表达策略与真实未通过边界、最终整合证据见natural-chat-advanced-r41-r42报告。

### 进阶交流：宿主项目说明按真实权限提供

DSH自有member-context仅在本回合workspaceAccess=none时省略宿主命名的harness:source、app:web-surface及文件展示说明，避免无关DSH开发信息重新定义普通交流对象；项目read/write与未知权限保持原文。真实assemble/refreshContext检查覆盖过滤、工程恢复、用户自定义策略及required身份保留。未更改固定Meta-Code来源、权限或调度，189来源/50适配与许可保持。真实语义失败及部分DOM观察边界见natural-chat-advanced-r43-r45报告，不以提示精简宣称自然度或成本已达标。

### 进阶交流：独立就绪工作的原生接收并发

teamWorkDispatch对本批已就绪的不同成员先逐项登记稳定输入、权限与代次，再并发等待原生接收，避免一个成员的连接检查或会话打开阻塞另一独立成员。依赖仍在后续tick收到真实结果后释放；原根目录读写锁、权限、停止和版本栅栏继续生效，已启动的接收在finally中收尾。Meta-Code实际advanceTeamWork仍逐项等待submit，此处单列DSH平台适配，不冒称上游已有。固定原文revision/hash/bytes与许可保持，仅更新该文件adaptedSha256，仍189来源/50适配。新增三项并发/依赖/失败/停止集成检查；正式样本与未通过的自然度、交接和验收记录见natural-chat-advanced-r46-r47报告。

### 进阶工程：原贡献到实际执行的一致交接

teamWorkRequests与groupResponseObligations按稳定贡献身份交接实际工程，保留原前提、用户等待及旧无歧义单步责任。groupExecutionContract允许已登记的本人执行贡献充当验收引用，使共同验收先登记、各人实际工程随后接入；仍核对不同成员、真实结果与工具证据。schema5将规范十进制字符串编号视为精确条目引用，数字原文优先，非规范格式不猜测。teamActivity/teamWork冻结每次实际输入的上下文来源，供验收读取，不改变权限或调度依据。

本地groupContributions合并虚拟贡献与执行图校验、保留已完成结果作历史诊断；groupContributionControl/groupWorkRevisions同步映射原生请求前提，用户更改仍不能重放未知执行。groupMemberPrompt将原贡献与真实任务一并提供，不按场景或任务关键词路由。八项新增集成检查覆盖双前提、等待、局部核对、循环、复用、原未结工作预算、共同验收与用户修订。固定189份来源原文revision/hash/bytes与许可保持，50份适配只更新本批实际文件哈希；本地新增模块不伪造上游原文。真实验收结果另记，受控通过不等同自然理解或9.2达标。

### 进阶工程：交接成员沿用已接收贡献身份

teamWork在schema5的实际工程交接中，以确切贡献key解析其已登记的唯一成员；member省略时复用这一事实，不再要求模型重复抄写。明确冲突或候选改派仍拒绝，无对应贡献及旧协议不推断接收人。groupContributions使用同一解析，拒绝用他人的稳定贡献身份创建实际工作；权限、资源与独立验收继续在原事务校验。两项新增集成检查覆盖省略冗余身份及冲突/未知/取消/旧版边界。固定189份来源及50项适配数不变，只更新teamWork实际适配hash，原文revision/hash/bytes与许可保持。验收侧单独展开本人成员实际executionItemIds，直接核对真实完成、时间与精确输入正文，不把交接正文当执行证据；该脚本不进入运行调度。

### 进阶工程：同源反馈的完成收尾

groupResponseObligations仅在原V5贡献有本人真实完成证据时结清该ID的旧反馈，未执行的交接、失败/未知原生结果、其他来源阻塞及旧协议不因此释放。未开始的同源过期解释停止派发，已完成解释保留历史。groupDialogue允许已满足全部责任且无待办的同源自动阻塞完成终态核对，不恢复任何执行，也不解除用户暂停、问题、预算或等待。三项集成检查覆盖真实反馈→交接→实际结果的恢复链、失败/未知/其他来源及用户暂停/旧版。验收器另查实际终态与仍有效的阻塞，不能以责任数组已满足冒充成功。189份固定原文revision/hash/bytes不变，50项适配只更新groupResponseObligations实际hash。

### 进阶工程：同一检查责任贯穿接收与实际工程

groupParticipationTypes允许V5阶段声明verifies；本地groupContributions按真实贡献key校验不同成员、执行要求与无环，将其保存为确切verificationTargets。teamWorkRequests在对应实际交接中继承全部目标和前提。groupExecutionContract允许写入复用已登记的独立检查，不要求每位写入者再次创建检查；最终交付仍要求不同成员的实际执行结果通过，计划本身不算证据。groupContributionControl/groupWorkRevisions同步未开始工作引用，旧数据缺字段不推断。

本地接收提示厘清已登记交付与额外自发讨论；成员仅收到与本项有关的已登记检查身份，沿用现有quiet语义，不自动将pass改为退订。新增集成检查覆盖两个写入共用一次检查、修改/用户等待/失败保留、非法及循环目标、撤回/同人成员/旧版。189份固定来源原文与许可不变，50项适配仅更新本批实际的类型、工程合同及交接绑定hash；本地文件不伪造上游来源。

r51真实运行保留了两类格式修正和一次检查未交接的失败。teamWork随后将宿主已给出的完整贡献ID与短key解析成同一身份；省略member/task时仅继承该确切贡献保存的本人和任务，不猜测未知任务或改派。groupChatProtocol将明确的blocked:false/null视作无阻塞，不让这个空声明丢弃同时提交的实际工作。groupMemberNeedsExecution沿本人feedbackFor读取原贡献，使工程反馈保留工程交接指导；DSH成员上下文对实际接收的交接回合投影阶段，说明当前工具边界不等于保存能力不足，不改变权限与工具过滤。身份复用/无阻塞、反馈提示及原生上下文检查分别覆盖这些真实失败来源。

### 群聊展示精简与动画修复（侧聊UI）

- src/collaboration/TaskCollaborationPanel.tsx：DSH嵌入式群聊可关闭旧活动控制条，成员图标与文字共享同一展示状态。
- src/collaboration/teamActivityPresentation.ts：统一成员展示状态与文案，保留原群聊工作优先级。
- src/collaboration/GroupWork.tsx：群聊流程默认折叠，标题显示当前活动类型并保留显式展开选择。
- src/collaboration/workPresentation.ts：允许群聊选择不自动展开实时日志，原调用默认行为保留。
- src/components/AgentConversation.tsx：转发群聊简洁活动摘要展示选项。
- src/components/ActivityTimeline.tsx：将活动类型摘要选项传入原活动渲染器，保留分组与明细。
- src/components/ActivityRenderer.tsx：群聊未知活动摘要显示其他活动，原始字段保留在展开详情。
- src/components/AgentActivityEntry.tsx：群聊活动摘要仅显示类型，明细仍保留真实命令和输出。
- scripts/test-group-work.mjs：按用户新要求验证实时及流式过程默认折叠，保留审批与手动展开回归。

仅改变展示：不修改调度、模型提示、工作预算、权限和结果判定。动画构建改用整段标识符单次重写，避免spin重复替换破坏group-work-spin等名称；回归覆盖重名后缀和多动画。来源原文提交/hash/许可保持不变。

### 实际执行阶段与缺失交付收尾（r53–r54）

DSH自有member-context/permission-policy按精确输入区分交接和实际执行，后者只保留当前工具、审批及原合同事实；tool-evidence精简重复说明，保留原始调用ID和最终结果要求。未扩大工具权限，旧无合同项不增加新合同。

teamWorkDispatch将V5确切原生已完成但缺正式文本的实际执行接入既有queueChatRepair，保存本项真实成功/失败证据，一次无工具整理通过原合同后才释放依赖。整理本身缺交付不再套用内部输入的一次重试；未知、取消、失效的执行不进入此路径，不重放工具、不公开推理。DSH本地groupChat对无原公开正文的结果整理使用同一模型本次summary完成原校验，不伪造占位成员发言。v3回归覆盖实际证据、依赖、一次成功/失败整理及未知/取消保护。

仅更新既有teamWorkDispatch实际适配hash，189份固定来源/55适配、原文revision/hash/bytes及许可保持；DSH本地模块不伪造上游来源。r53真实失败与r54正常两步、未触发真实故障恢复的边界见natural-chat-advanced-r53-r54报告，不宣称提示精简等于成本达标。

## r57：可选接话的回执含义

对照 Meta-Code 当前 messageReceiptModel 的 observe/speak 投影后，DSH 本地 groupMessageReceipts 为“可选发言、尚无本人责任”的原生回合增加 considering 展示阶段。该回合在同一次模型输入中可以阅读、安静退出或真正发言，因此运行中显示“正在阅读并酌情接话”，不预告一定回答；正式公开结果、pass、失败和取消仍从各自真实回执投影。实际执行优先显示执行，已接受本人责任仍显示回复。没有新增调用、持久字段或调度路径，不恢复统一活动栏。仅更新已有 messageReceiptModel 适配 hash；原文提交、hash、bytes 和许可不变，本地共享模块不伪造上游条目。

## 统一右侧成员中心与可复用配置（侧聊）

TaskCollaborationPanel 增加可选 unifiedMembers，DSH 将群名、阅读筛选、成员状态、原生会话、编辑及增删集中在内部右栏，停用重复抽屉；通用面板默认行为保留。MemberConfigurationForm 复用原 MemberAdmission 接收与真实连接验证，增加新建/预设两种入口、独立新建草稿、直接展示模型思考强度及头像选择。memberAdmission 仅扩展配置类型的可选 avatarId，未改变权限、工具、调度或完成证据。

预设库为 DSH 自有实现，保存在插件现有 SQLite 的独立表，跨工作区复用；沿用插件数据目录与 DSH_HOME 的现有范围，不另承诺 profile 隔离。只保存模型、称呼、权限选择、思考强度和头像，不保存原生会话、工作目录、审批或历史；使用预设仍须按目标工作区走原接收验证。成员与预设为各自配置副本，更新或删除预设不联动已存在成员。仅更新以上三份已有迁入文件的 adaptedSha256 和说明，固定来源原文提交/hash/bytes 与许可保持。验证范围及真实宿主重载结果见 docs/parity/member-center-presets.md。

## r59：历史控制校正期间保留语义接收检查点

r58真实运行暴露：收件与本人责任已解析，但历史控制引用正在一次私有校正时，routing已是applied，旧贡献和本条旁问会提前派发，可能错过暂停或撤回。DSH本地groupChatProtocol统一识别仍在等待/运行的接收控制校正；teamActivityDispatch沿用既有检查点收集在途结果，groupDialogue沿用同一事实限制本条公开贡献，允许原有无工具校正继续。校正结束或已提交控制后沿原控制事务处理，不增加调用、持久字段、关键词路由、执行器或统一状态栏。

受控v3行为测试先复现提前派发，修复后核对旧后续和新旁问均等待，成功暂停后旁问正常回答，恢复只接续原贡献且不重放成果。仅更新已有teamActivityDispatch适配hash；DSH自有协议及回归文件不伪造上游来源，189份固定原文与许可不变。r57原错误断言和r58真实失败均保留，正式重载及新的真实控制验收单列。

## r61：按实际阶段交付工程协议

r60真实工程检查中，已授权成员反复将文本team_update当作原生工具调用，最终误报没有项目能力；未发生实际项目操作。V5成员输入将既有工程指导拆为交接与结果两段：交接给出完整requests文本结构，执行只接收实际result要求。明确标记属于最终回答文本而非原生工具；工具策略仍拒绝原生团队调用，拒绝原因提供真实文本交付方式，不接受工具参数作为执行授权。旧调用方继续使用原组合指导，不改变合同、权限、结果门禁或调度。

新增阶段与原生团队拒绝回归，核对原用户要求和前提仍保留。仅更新既有groupExecutionContract适配hash；DSH本地模块不新增虚构来源条目。固定189份来源原文与许可不变，正式构建和真实复验另记。

## r63：资源锁与项目变化分开

r61/r62纯诊断真实触发了“write资源必须另派成员验收”的协议修正；运行测试虽需终端及独占资源，却没有请求修改项目，额外复核还唤醒了原本等待的成员。V5工程合同新增可选changesProject，纯检查显式false时仅免除自动强制增派验收，原用户指定的检查贡献和依赖不撤销；创建/修改/构建交付产物或缺省声明继续原验收门禁，旧协议保持原行为。false与写文件能力或交付产物冲突直接拒绝，真实文件变更证据也不享受检查豁免；已登记效果不可用同key改写。保存权限、工具过滤、终端资源锁、审批与实际证据要求不变。这是工作效果声明，并非终端副作用沙箱；不静态猜测任意命令含义。

当前协议的私有工程交接修正也只提供requests指导，避免再次混入尚未运行的结果模板。回归覆盖纯检查沿用本人身份、实际写入仍需不同成员、显式用户检查保留、合同不可变、矛盾声明和旧协议。仅更新既有groupExecutionContract适配hash，189份固定来源原文/许可保持，正式加载与真实复验另列。

r63真实复核进一步暴露对artifacts的过严假设：该字段只约定路径存在与版本，不表示本项创建/改写。已取消false与artifacts列表的自动冲突，保留显式write-files冲突、真实文件变更和独立验收要求。追加实际结构回归，不因只列待检查路径额外调用协议修正。原始r63已发生的1次修正照实保留。

## 2026-12-11 恢复闭环 R1

teamActivity.ts增加原生投递事实及恢复投影类型；teamWorkDispatch.ts区分尝试与实际接收计数，保留历史submittedAt停止/编辑栅栏，用原生投递事实核对迟到结果。插件会话获取、outbox时间和能力快照由本地桥接实现。固定来源与原文hash不变。

## 2026-12-11 恢复闭环 R2

collaborationRoutes.ts新增可选recoverInput端口和精确原请求恢复入口，保留原任务/成员权限、版本与幂等请求；teamWorkDispatch.ts透传结构化投递事实。宿主GroupRecovery从现有tick驱动有限恢复，原生模型重试纳入恢复预算；失败分类、路由/模型冷却与合法句柄核对在本地桥接，未知工程不重放。


## 统一恢复展示（2026-12-11，R3）

TaskCollaborationPanel/TeamActivityBar 使用宿主 RecoveryView 的允许动作，不再用提交时间、中文错误或次数推导 DSH 的恢复按钮；同一区域按失败成员呈现，保留查看原生记录、成员设置和可编辑接续草稿。groupRunState 将有限自动核对与等待纳入现有停止入口，暂停/完成不继续投影运行。原文 hash 与固定来源提交保持不变，仅更新三项 adaptedSha256。本地 GroupRecovery 补齐恢复后原生再次失败时的周期接续，保留已耗预算。

## 2026-12-12 V3.1 自然交流与智能参与

沿用既有协议 5 和任务账本。groupParticipationTypes 增加首次关注名单、随具体发言保存的邀请与作者关注；groupResponseObligations 同步替换后的范围。teamWork、teamWorkDispatch 与 teamHandoff 将同一交流内已提供的资料与本次实际可见证据分开，不重复放入通用历史，独立、执行与依赖输入保留原路径。五项来源仅更新 adaptedSha256，原文、提交与许可不变。

本地群聊模块 groupChat、groupChatAudience、groupDialogue、groupChatProtocol 实现按关注派发、定向邀请和候补；groupReceptionPrompt、groupMemberPrompt 精简普通交流和私有接收说明；test-group-chat-v3 增加并发邀请、增量材料与旁听回归。DSH 桥接中的 adaptiveReception 由插件配置显式启用，只在适配器提供相邻档位、成员没有指定强度的首次私有接收中生效，默认保持原档。

## 2026-12-12 DSH 群聊交互

- 2026-12-12 DSH UI · TaskCollaborationPanel.tsx, TaskGroupComposer.tsx, timelineModel.ts — 统一显式提及、收件范围、发送守卫与临时草稿恢复。

- 2026-12-12 DSH UI · TaskCollaborationPanel.tsx, TaskGroupComposer.tsx — 提及候选跟随光标并支持键盘，整理发送方式、文件引用与编辑影响提示。

- 2026-12-12 DSH UI · TaskCollaborationPanel.tsx — 移出成员需确认，保留原生执行约束，并显示失败反馈。

- 2026-12-12 DSH UI · GroupMessageMeta.tsx, GroupWork.tsx, TaskCollaborationPanel.tsx — 保持恢复入口可重新展开，按真实状态展示成员与回执。

- 2026-12-12 DSH UI · GroupWork.tsx, TaskGroupTimeline.tsx — 长回复作者定位、独立新回复计数及长正文折叠。

- 2026-12-12 DSH UI · GroupMessageMeta.tsx — 保留回执的悬停和键盘聚焦状态提示，展开详情时收起重复提示。

- 2026-12-12 DSH UI · TaskCollaborationPanel.tsx, TaskGroupComposer.tsx — 最近引用文件复用既有工作区校验，重新引用可替换原文件选段。

- 2026-12-12 DSH UI · TaskGroupComposer.tsx — 从发送设置进入共同约定时保护原草稿和可见范围。

- 2026-12-12 DSH UI · TaskCollaborationPanel.tsx — 输入框上方的工作状态折叠为成员头像和状态图标，详情可展开。

### V3.1 质量复验改动

- `server/tasks/groupDialogue.ts`、`groupParticipationTypes.ts` 区分已应用的续办控制与回答完成。可选回复交接只含回复正文时保留该正文，协调和工程交接继续走原校验。
- `server/tasks/groupMessageReceipts.ts`、`src/collaboration/GroupMessageMeta.tsx`、`TaskGroupTimeline.tsx`、`messageReceiptModel.ts` 通过宿主提交的控制关联展示原任务的执行、等待和验收状态。局部续办完成后，根据原任务剩余的贡献和确认门禁保留等待提示。
- `server/tasks/roomDelivery.ts`、`teamHandoff.ts` 在公开、显式选择单人且收件人唯一时，沿原投递机制增加有上限的公开历史，保留已核验引用并按消息 ID 去重。
- `server/tasks/groupChatAudience.ts` 用已有已读证据合并同作者逐字重复的可选通知，新增资料、不同作者和明确邀请仍按原逻辑处理。

2026-12-12 控制事务适配。允许以确切贡献 ID 提交该项的文字调整，并在同一批次内将后续局部控制关联到改写后仍属本人的贡献。继续使用现有的贡献版本、控制事务和权限校验。

2026-12-12 私有接收复验。`groupChat.ts` 保留先发后接的有效明确回应责任，继续核对角色、依赖和会话范围。`groupReceptionPrompt.ts` 区分旁听与后续自主发言。
