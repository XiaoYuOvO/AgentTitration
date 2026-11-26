# 综合审查结论与修复方案

**开发版实施原则。当前版本不考虑向后兼容。** 规格和契约变更时，直接替换受影响的完整条目，同步更新实现、调用方和测试。需要保留的已有数据，由负责该项变更的编码 Agent 在实施时单独手动转换为新格式，并核对迁移结果。产品运行时只处理当前格式。

**结论。** 用户已授权 Agent 运行明确确认的草稿，也已取消按清洗轮数、来源孔、目标管、深度和体积组合逐项追加实机验收。当前最影响现场闭环的是三件事：DSH 登记的库存与执行库存可能分离，孔位编辑可能发布错误坐标，原目录更新轴配置后液路交接可能无法成立。三者分别涉及用量、落针位置和实机准入，应先于界面整理处理。模拟横移的回归也应优先修复，以恢复主流程的验证手段。

**审查范围。** 分支 `dsh`，北京时间 2026-11-26 16:30 至 11-27 00:20:42，范围 `2e470d4f..f13bd192`。Git 计数为 40 个提交，其中 22 个以 `docs` 开头，另有 6 个 `feat`、11 个 `fix`、1 个 `chore`。合并来源为一号（Gemini 4 Neon）、二号（OpenAI Codex，基于 GPT-6）和三号（Google Antigravity，具体模型未披露）。下文括号中的“一、二、三”标识提出该问题的报告。复核者为 OpenAI Codex（基于 GPT-6）。

## 原会话与分歧裁定

依据用户会话 `01a1fd37-d970-7903-8595-9bbc60f85567`，下列时间均为北京时间。

| 争议 | 核实结果与处理决定 |
|---|---|
| **孔心方案是否获批，8 份暂存文档是否应直接提交** | 11-26 16:24 用户说“采用你提出的这个孔心登记校准逻辑”，要求先改文档并暂存。23:13 又要求实现并上线。方案方向已获认可。18:57 的 `6c3cc64c` 确实将孔心章节夹进轴配置方案。审查终点仍有 8 份相关暂存文档。后续应按所属条目核对并提交，不能把全部暂存稿视为已审定的最终规格。 |
| **自动判空是否已经交付** | 11-27 00:02 用户讨论在 DSH 补齐交接，00:03 提出“当注射器在最下端时即为空筒，而不需要我额外的确认”。00:07 明确要求移除额外实机验证。前者是明确表达的使用预期，触发时机和持久化接口尚待确认；后者是已授权且已实施的准入变更。代码已恢复上端人工零点，尚无 DSH 内按下端读回自动交接的路径。23:55 用户明确暂缓 Z 归零范围故障。 |
| **交接是偶发失效还是永久锁死** | 发现的配置启用记录确有不同的初始化摘要 `29d85aad…` 和配置摘要 `46d91951…`。交接入口要求声明匹配当前配置，日志提交要求同一字段匹配初始化摘要。两摘要不同且需要重新交接时，现有路径无法完成。该证据足以确认软件阻断，无法据此推断所有任务永久停机或当前运行进程已加载审查版本。[入口](../shared-service/src/infrastructure/runtime/field-device.ts) · [日志校验](../shared-service/src/infrastructure/persistence/field-handover.ts) |
| **导出后新增的现场数据何时会丢失** | XLSX 解析先继承登记的导出基线。风险在其后的 JSON/XLSX 共用三方合并：只遍历文件里的键，另行继承现场 `hole_arrays`。若导出时尚无新字段、现场后来新增这些字段，而文件又修改了其他布局内容，生成的整组候选可能丢失现场新增的标定、液面或废液绑定。未改布局的导入不会仅凭缺字段提交布局。派生 XY 缺少重算是另一项可独立触发的问题。[工作簿解析](../shared-service/src/infrastructure/lab-workbook/import-workbook.ts) · [字段合并](../shared-service/src/domain/lab-import-fields.ts) · [布局差异](../shared-service/src/domain/lab-import-diff.ts) |
| **校准失联是否应直接放行** | 21:03 用户要求补齐原注射泵点动结案及 HOLD 恢复。规格要求证据不足时保留锁定。当前缺口是部分请求跨重启仍待核对，现有人工核对入口无法处置该类校准记录。历史上另一通信代次的一次成功切阀可以满足“后续成功”筛选条件，却不能证明 B1 的原运动结果。需要补齐按资源取证和人工处置，不能用重启、目视停稳或无关成功终态补造原执行量。[校准规格](../shared-service/docs/spec/workbench-calibration.md) · [校准日志](../shared-service/src/infrastructure/persistence/calibration-journal.ts) |
| **读取板端计数是否违反只读要求** | 23:07 用户要求初次进入和手动刷新都实读板端。现有一次正常刷新执行 10 条查询，其中 8 条请求更新投影；查询会生成日志并可能推进设备版本。代码未发送运动命令。问题在重复刷新产生版本冲突及历史管理事实增长。报告估计的固定日志条数和内存增速未经测量。保留刷新行为，评估去重和证据保留，不据此强制改为 POST。[查询实现](../shared-service/src/infrastructure/runtime/runtime-calibration-motion.ts) · [事实保留](../shared-service/src/infrastructure/persistence/business-commit-state.ts) |
| **模拟回归、清洗预算和失败数如何归因** | Z 停机检查在区间起点已存在，`f13bd192` 只给 `!device.mock` 补查，模拟仍有缺口。三号报告的全量 665 项失败是其运行记录，不能全部归因于 Z。另据运行时装配，发布泵标定以及重启加载标定后会更新 `device.field.snapshot`，因此“清洗步数必然沿用初始化值”不成立。建议统一用当次执行快照计算并以回归用例核对。[停机补查](../shared-service/src/application/tasks/primitives/position-query-support.ts) · [快照装配](../shared-service/src/infrastructure/runtime/recovered-wait-application.ts) |
| **迁移差一步是否可以放宽** | 手动转换需要保留的布局时，同一工作位应保持原整数目标脉冲。按现有 X 比例 `120/19533` 计算，旧目标 1.5 步量化为 2 步，而先舍入毫米到六位、再按近似比例反算可得到 1 步。编码 Agent 应在独立迁移时逐点核对整数脉冲。实测重新定位属于现场布局变更，另行预览和确认。[数值契约](../docs/spec/numeric-contract.md) · [迁移实现](../shared-service/src/domain/hole-registration.ts) |

## 按优先级执行的修复方案

P0 涉及实机数据、定位正确性或当前闭环阻断。P1 涉及主流程恢复、执行一致性与可靠重试。P2 涉及操作反馈、契约整理和工具检查。编号也是建议实施顺序；每项给出可观察的验收结果。

### P0　先打通可信的现场数据与液路交接

1. **统一库存和来源的执行依据（二、三）。** 在同一权威提交边界处理 DSH 新增来源、登记余量、换批及任务预留和结算，使目录、准入、执行、重启回放读取同一余额与占用。编码 Agent 手动迁移要保留的库存时，按来源核对目录余额、预留与结算记录，将无法核实的余额标为待核对。现场快照复用条件应包含来源变化；停机检查应覆盖当前全部库存实体。预览、添加、完成及后置清洗都按唯一活跃来源解析格位。**验收**：从空目录新增来源并登记余量，新任务可取得该库存；下调余量后超量计划被拒；停用旧瓶并在同孔登记新瓶，预览和执行均选新瓶；结算和重启后 DSH 余额一致；有预留的新来源能阻止停机。沿用已受理任务的固定快照。[目录提交](../shared-service/src/infrastructure/persistence/journal-writer.ts) · [执行快照](../shared-service/src/infrastructure/runtime/runtime-calibration-records.ts) · [添加查源](../shared-service/src/application/actions/add/add-inspection.ts) · [停机检查](../shared-service/src/infrastructure/runtime/recovered-wait-application.ts)
2. **所有布局写入口统一验证派生坐标，保全并发编辑的数据（一、二、三）。** 孔心发布、普通编辑、JSON 和 XLSX 导入在服务端按最终布局重算阵列目标管和已绑定废液孔的 XY。独立工作位保留自身坐标。当前格式的导入按导出基线区分未修改字段、显式编辑和版本冲突，已登记证据只能按契约往返，新证据关联受理的采集请求。**验收**：已登记架上的目标记录与阵列给出不同 X 时，绝不发布两套位置；在当前格式的工作簿中只修改容量，导出后由现场新增的架定位、孔心证据、液面和废液孔都保留；同时改动同一字段时返回冲突；任务使用已预览并确认的脉冲。[整组提交](../shared-service/src/domain/lab-data-changes.ts) · [布局校验](../shared-service/src/domain/runtime-data-references.ts) · [执行定位](../shared-service/src/domain/transfer-location.ts)
3. **修复配置交接摘要，并在 DSH 内实现下端自动判空（一、二、三）。** 分别校验运行目录的初始化身份与当前启用的配置，在新的交接声明、日志提交和回放规则中明确两个摘要的用途。保持上端为校准显示零点，以经标定的机械下端作为排空位置。共享服务在参考有效、B2 静止且计数与位置一致、阀在排液位、无在途或未决影响时，持久化本次空筒交接依据。DSH 显示交接结果或具体缺项。建议在已有准备或复核流程中自动触发，具体入口在实施前确认。**验收**：修改轴参数后使用原目录正常启动；达到已标定下端时无须额外点击确认空筒；上端、错阀位、参考丢失均不能登记空筒；同次交接重试不重复结算，重启可追溯。保留草稿修订确认、MCP 现场提交开关和实时准入。[现场配置](../shared-service/src/infrastructure/runtime/runtime-field-profile.ts) · [交接记录](../shared-service/src/infrastructure/persistence/field-handover.ts) · [清洗准入](../shared-service/src/infrastructure/runtime/field-device.ts)
4. **恢复模拟移液验证路径（一、三）。** 为主机模拟、Pico 模拟及实机分别使用其支持的停机依据。平台版本刷新后若 Z 停机状态未知，应先取得本次停机证据，再按真实高度决定横移或抬针。**验收**：在清洗和添加的正常调用路径中，模拟能从抬针进入横移并完成结算；模拟和实机的待定停机状态均不能直接发 XY 指令。复用现有驱动测试验证滴加、滴定和加水的共用路径。用户暂缓的现场 Z 归零行程调节另行处理。[位置刷新](../shared-service/src/application/tasks/primitives/position-query-support.ts) · [运动条件](../shared-service/src/application/actions/transfer/position-motion.ts)

### P1　恢复、校准与提交一致性

5. **校准故障按请求、设备和资源结案（一、二、三）。** 区分设备拒绝、通信失联、存储失败、已发生部分效果和无法确认的效果。明确未发运动或已证实无效果的失败；多阶段请求若已有实际运动，保存该段证据。对过期 RESULT、未登记即失联和非泵动作缺终态，提出有权限、有记录的人工处置后再恢复业务。按受影响资源作废参考并重建；无法证实的执行量保留未知。按原编号记录已查结果、解除 HOLD 和复核完成的阶段，使中途失败可续办。候选重连口关闭时清除无效句柄；存储故障停止控制只使用已核实可用的通道，通道不可用时报告原始原因。配置启用记录须等本轮 SYNC 与四轴 CAPS 复核完成后发布。**验收**：模拟一次泵终态丢失、一次跨板无关成功、一次重连中断和一次日志故障；跨重启可查原请求，原点动不重发，监测期间不产生配置启用成功记录。人工处置所接受的现场证据及权限待确认。[校准恢复](../shared-service/src/infrastructure/runtime/runtime-simulated-device.ts) · [原请求证据](../shared-service/src/infrastructure/persistence/calibration-journal.ts) · [配置启用](../shared-service/src/infrastructure/runtime/recovered-wait-application.ts)
6. **对称处理 B1/B2 使能与早停（一、三）。** 当所需板尚未使能且当前已有运动许可时，校准与任务启动均在撤销许可前取得最新 SYSTEM 状态并检查空闲、故障及状态版本。固件区分相对 PMOVE 尚未发往板端的早停与已发出但缺少计数依据的情况。**验收**：先切阀或点动注射泵再归零 XYZ，反向切板及紧接的任务 `start` 均使用最新版本；覆盖 `relative=1` 的正常执行、行程限制、读取基线前和实际启动后的停止与证据分类。[校准使能](../shared-service/src/infrastructure/runtime/runtime-calibration-motion.ts) · [任务启动](../shared-service/src/application/actions/basic/startup-preparation.ts) · [固件运动](../firmware/at1/movement.py) · [停止判定](../firmware/at1/stopping.py)
7. **统一毫米标定和采集依据，独立迁移存量坐标（一、二、三）。** 新格式以毫米保存布局 XY。需要保留的任务快照由编码 Agent 单独手动转换，核对其固定工作位对应的整数目标脉冲。各轴继承当前有效比例；单轴发布时保留另一轴比例，检查当前已发布工作位行程。采集依据单独绑定 X、Y 发布修订号。手动转换存量坐标时使用该设备的有效标定比例。缺少依据或整数目标脉冲不一致的工作位列为待核对。现场重新实测的工作位按当前毫米布局预览，确认后发布。主机模拟归零产生软件证据，应在模拟模式接受并支持 HOME 后点动；现场继续核对板端依据。保留模拟独立执行布局的契约。**验收**：载物台三点、试管架两点、独立校验孔、半步、越界、相同系数重新发布和只发布 X；独立核对所保留快照在转换前后的目标脉冲，并验证当前布局的预览与发布脉冲一致。[采集与求解](../shared-service/src/domain/hole-registration.ts) · [轴换算](../shared-service/src/domain/axis.ts) · [标定记录](../shared-service/src/infrastructure/runtime/runtime-calibration-records.ts) · [模拟 Pico](../shared-service/src/infrastructure/simulation/simulated-pico.ts)
8. **让 Agent 重试和清洗缺项可操作（一、三）。** 保留草稿、修订、运行序号及模式绑定；区分明确未受理、已受理和结果未知。仅在有原回执证明未登记且未创建任务时允许安全重试；跨实例结果未知时先核对原回执，避免重复实机运行。保留普通 HTTP 错误与成功 HTTP 内失败回执的 `missing` 和字段诊断；分别报告权限关闭、设备未就绪和模式不符。计划使用清洗时，在预览说明未绑定的入口名称，以同一执行快照和标定计算各轮需水量。**验收**：权限关闭、未绑定水源、库存不足、明确拒绝后重启、受理后丢回复均返回可区分结果；同一运行不会创建两项任务。[草稿运行](../dsh/src/plans/experiment-run.ts) · [运行记录](../dsh/src/plans/run-library.ts) · [计划分析](../shared-service/src/domain/plan-analysis.ts) · [现场预算](../shared-service/src/infrastructure/runtime/field-device.ts)
9. **修复初始化输入复制回归（三）。** 首次模拟初始化进入异步写入前固定输入，用同一份数据校验、提交和回读。实机空目录仍允许只有设备实体。**验收**：调用者在启动异步初始化后立即修改原输入，日志仍保存原证据，重复调用保留已发布文件。已复现失败；单凭其在 17:46 被发现，无法认定是 `60c1afb7` 首次引入。[初始化实现](../shared-service/src/infrastructure/persistence/initial-publication.ts) · [现有测试](../shared-service/tests/persistence/initial-publication.windows.test.ts)

### P2　操作反馈、工程规范与文档收尾

10. **校准读回与 DSH 反馈（一、三）。** 保留首次进入、刷新、操作后的板端读回，并区分采样和业务状态变化。量测重复刷新产生的投影、日志和版本推进，保留恢复所需证据；验收两客户端刷新时不会因无变化采样造成无意义的版本冲突。孔心采集、保存超时或结果未知时保留原请求号并可复核；切架清理旧预览，标出已占用孔与可达性、定位依据及正确单位；重新进入并刷新成功后清除旧错误。停用预览列出具体孔和入口，UUID 按契约忽略大小写，固定水源表单按当前契约提供有效来源选项，存量绑定在手动迁移时核对；用户可见操作统一为“登记余量”。[校准查询](../shared-service/src/application/service-calibration.ts) · [孔心面板](../dsh/src/client/hole-registration.tsx) · [孔位图](../dsh/src/client/layout-fixture-map.tsx) · [来源页](../dsh/src/client/source-directory.tsx)
11. **修复本轮规范与诊断测试（一、二、三）。** 将预览摘要计算移至符合依赖方向的适配层；按当前契约统一板端读回参数的协议表示，同步服务端与 DSH 调用。孔架算法和设备状态操作使用完整静态分派，HOME 分组使用既有协议枚举；高复杂度函数随对应功能修复拆分。启动故障测试核对结构化诊断、原始调用栈及清理异常。清理退役表单、过时词条及其引用；现场启动脚本保留可配置的 CLI 路径和已约定的环回地址与端口，改进默认路径发现。其余既有 lint 和视觉文档断链单列维护。验收根工程、DSH 类型检查、本轮 lint 项及受影响测试。[领域模型规范](../docs/spec/typescript-domain-model.md) · [启动诊断测试](../shared-service/tests/service/runtime-startup-fault.test.ts) · [DSH 启动脚本](../run/start-dsh.ps1)
12. **按组件同步有效文档（一、二、三）。** 对照原会话逐条核对暂存稿，涉及 P0/P1 的规格随各批方案优先提交。根级契约写清孔心、毫米、可选浸入深度和当前准入，更新导航；共享服务写清初始化库存文件与实时库存、允许原目录修改的轴配置范围、设备级证据、清洗水源和泵标定；DSH 的工具表、面板、技能和配置重载说明写清 MCP 实机权限、不同模式和操作名称。取消已验证轮数或试剂组合的门槛，保留设备能力、归零、停稳、行程、泵标定、库存及容量检查。复核现有 8 份暂存稿与本轮范围，分别提交所属完整条目。[文档入口](../docs/README.md) · [实施方案](../docs/spec/implementation-plan.md) · [计划契约](../docs/spec/plan-contract.md) · [服务配置](../shared-service/docs/spec/runtime-and-discovery.md) · [清洗规格](../shared-service/docs/spec/liquid-path-and-cleaning.md) · [MCP 工具](../dsh/docs/spec/mcp-tools.md)

## 核验记录与实施顺序

本次在审查终点运行三组定向 Vitest 测试，共 18 项，11 项失败、7 项通过。其中首次模拟日志初始化 1 项失败，启动诊断 2 项失败，添加来源定位执行器 8 项失败；多项执行器用例在共用清洗准备阶段已失败。本次 lint 检查重现 12 项错误，其中 2 项位于本轮新增的孔心摘要依赖和板端读回 Schema，另 10 项涉及 DSH 错误码边界。文档链接检查报告 1 个既有断链。原报告记录两套 TypeScript 检查通过、固件现有测试 40 项通过，且缺少相对点动的关键回归。全量 Vitest 统计采用三号报告记录，本次未重跑全量，也未操作现场设备。

实施时先确认每批方案，提交对应 intent、spec、impl 的完整条目，再单独提交实现。优先恢复模拟验证路径，同时修正库存、布局和交接；再处理 P1 恢复与操作路径。每项沿正常入口验证一轮主流程及所列回归。一个功能累计三轮关键验证仍未通过，按项目约定暂停并协商。现场验收以用户安排为准，无须为每种实验参数组合追加验证。
