# AgentTitration 项目文档导航

## 按组件阅读

| 范围 | intent：目标与约束 | spec：设计与契约 | impl：当前代码与运行 |
|---|---|---|---|
| 跨组件 | [项目目标](<intent/project.md>) | [系统架构](<spec/architecture.md>) | [集成状态](<impl/README.md>) |
| DSH 插件 | [插件目标](<../dsh/docs/intent/001-dsh-plugin.md>) | [插件架构](<../dsh/docs/spec/architecture.md>) | [插件实现状态](<../dsh/docs/impl/README.md>) |
| 共享上位机服务 | [服务目标](<../shared-service/docs/intent/001-shared-device-service.md>) | [服务架构](<../shared-service/docs/spec/architecture.md>) | [服务实现状态](<../shared-service/docs/impl/README.md>) |
| PicoPython 固件 | [固件目标](<../firmware/docs/intent/002-pico-firmware-rewrite.md>) | [固件架构](<../firmware/docs/spec/pico-firmware.md>) | [固件实现状态](<../firmware/docs/impl/README.md>) |

## 当前实施依据

枚举、Axis、执行上下文、原生内存登记和错误边界已有实现。UV 结算上下文与圈复杂度检查已接入。13 个硬超限函数已按[存量治理方案](<../shared-service/docs/spec/complexity-reduction.md>)完成清理与拆分。首批 MCP 已接入，入口与验收见[MCP 实现状态](<../dsh/docs/impl/README.md>)。各项的需求、设计与代码入口如下。

| intent：目标与约束 | spec：设计与契约 | impl：当前代码 |
|---|---|---|
| [TypeScript 枚举与处理器](<intent/typescript-enums-and-dispatch.md>) | [枚举与静态分派](<spec/typescript-domain-model.md>) | [枚举与处理器入口](<../shared-service/docs/impl/domain-objects-and-contexts.md#枚举与静态分派>)、[Schema 共享编译](<impl/schema-compilation.md>)、[汇总生成](<impl/schema-index-generation.md>) |
| [Axis 领域对象与坐标规则](<../shared-service/docs/intent/002-axis-domain-model.md>) | [Axis 接口与坐标规则](<../shared-service/docs/spec/domain-objects-and-contexts.md#axis>) | [轴对象与调用方](<../shared-service/docs/impl/domain-objects-and-contexts.md#axis>) |
| [执行前置校验与专用上下文](<../shared-service/docs/intent/003-validated-execution-contexts.md>) | [固定任务与执行上下文](<../shared-service/docs/spec/domain-objects-and-contexts.md#固定任务保证>) | [固定任务与本次决策](<../shared-service/docs/impl/domain-objects-and-contexts.md#固定任务与本次决策>) |
| [原生调用内存分配登记](<../shared-service/docs/intent/004-native-allocation-scope.md>) | [原生文件原语与生命周期](<../shared-service/docs/spec/windows-platform.md#原生文件原语>) | [原生内存登记](<../shared-service/docs/impl/domain-objects-and-contexts.md#原生内存登记>) |
| [内部错误码与开放边界](<../shared-service/docs/intent/005-error-code-boundaries.md>) | [错误类型与开放边界](<../shared-service/docs/spec/error-code-boundaries.md>) | [错误边界实现](<../shared-service/docs/impl/error-code-boundaries.md>) |
| [函数圈复杂度](<intent/typescript-enums-and-dispatch.md#函数圈复杂度>) | [双阈值与存量许可](<spec/engineering-delivery.md#圈复杂度>)、[13 项治理方案](<../shared-service/docs/spec/complexity-reduction.md>) | [代码质量工具与安装](<impl/code-quality.md>)、[治理实现](<../shared-service/docs/impl/complexity-reduction.md>) |

## 根目录：跨组件契约

- [开工与多 Agent 实施计划](<spec/implementation-plan.md>)：里程碑、Agent 分工、工期、依赖与并行边界。
- [实施任务清单](<spec/implementation-tasks.md>)：按 Agent 维护的工作包和阶段验收状态。[M1-G1 验收](<impl/m1-g1-acceptance.md>)已通过，CLI/MCP 均可完成等待与单次添加，并查询任务及权威日志。
- [工程结构、构建与交付](<spec/engineering-delivery.md>)：依赖、Schema、构建命令、验收与停机升级。
- [计划输入与液量](<spec/plan-contract.md>)：动作对象、初始液量、滴定预算和人工修订。
- [布局、药品与来源库存](<spec/lab-data.md>)：JSON 运行数据、库存扣减、共享编辑及 XLSX 往返。
- [数值、单位与量化](<spec/numeric-contract.md>)：严格输入、标定比例、整数脉冲、分份与时间。
- [客户端身份与权限](<spec/client-access.md>)：MCP、视觉和管理用途的认证与授权边界。
- [本机客户端接口](<spec/client-api.md>)：HTTP 路由、视觉 WS、请求结果、版本和错误。
- [视觉协作与预算](<spec/vision-collaboration.md>)：有限体积、自动补取、受控急刹、确认量和预算修订。
- [视觉项目资源](<spec/vision-projects.md>)：Agent 生成配置、固定版本引用与 C# 加载。
- [C# 泵接口兼容](<spec/csharp-pump-compatibility.md>)：IPumpDevice 方法映射、独立计量与最小对接范围。
- [请求一致性与恢复](<spec/request-consistency.md>)：实例、去重、任务版本和事件快照。
- [设备人工核对](<spec/reconciliation.md>)：逐项核对、余液声明、设备解锁与故障任务结束。
- [服务发现与启动协作](<spec/service-discovery.md>)：运行目录、动态端口、发现信息和客户端连接。
- [AT1 词汇表](<spec/at1-glossary.md>)：运动许可、通信与运动状态、执行单元、停止和业务提交。
- [AT1 主机协议](<spec/pico-protocol.md>)：共享服务与 Pico 的请求、登记、同步和结果。
- [AT1 工程映射](<spec/at1-engineering.md>)：资源集合、结果包装与独立模拟配置。
- [AT1 操作与停止](<spec/at1-control.md>)：操作门禁、受控 ABORT、设备 HALT、异步结果与存储故障停止。
- [执行时序图](<spec/pico-execution-sequences.md>)：正常执行、并行、中断、失联和两端重启。

## DSH 插件接口

- [插件构建与交付](<../dsh/docs/spec/build-delivery.md>)：包入口、preset、skill、依赖与安装验收。
- [MCP 工具](<../dsh/docs/spec/mcp-tools.md>)：工具参数、JSON 文本结果、等待和底层工具可见性。[独立服务验收](<../dsh/docs/spec/mcp-runtime-acceptance.md>)覆盖正式启动与重启，入口见[验收实现](<../dsh/docs/impl/mcp-runtime-acceptance.md>)。
- [布局与药品编辑面板](<../dsh/docs/spec/lab-data-panel.md>)：图形编辑、库存、导入导出及共享 Host 操作。

## 共享服务内部规格

- [命令模型](<../shared-service/docs/spec/command-model.md>)。
- [启动依赖与纯检查](<../shared-service/docs/spec/startup-inspection.md>)规定后续资源静态规划及可信参考复用，代码与验证见[纯检查说明](<../shared-service/docs/impl/startup-inspection.md>)。[检查原子提交](<../shared-service/docs/spec/startup-inspection-commit.md>)规定Accepted开始、完成/交接、暂停及私存/重放重算，代码与验证见[原子发布说明](<../shared-service/docs/impl/startup-inspection-commit.md>)。原生准备与正式入口按后续增量接入。
- [M1 类型、端口与状态映射](<../shared-service/docs/spec/m1-contracts.md>)。
- [首版动作行为](<../shared-service/docs/spec/action-behavior.md>)。[取排液位置解析](<../shared-service/docs/spec/transfer-location.md>)从固定任务解析来源、目标和废液轴步数，代码见[位置解析实现](<../shared-service/docs/impl/transfer-location.md>)。[定位阶段决策](<../shared-service/docs/spec/transfer-position.md>)定义抬针、平移、下针与返回安全高度的候选，代码见[定位决策实现](<../shared-service/docs/impl/transfer-position.md>)。设备依赖见[模拟针筒运动](<../shared-service/docs/spec/simulated-syringe.md>)，代码入口见[针筒与阀依赖实现](<../shared-service/docs/impl/simulated-syringe.md>)。
- [加水定位预留与结算](<../shared-service/docs/spec/water-position-transition.md>)定义完整定位单元及任务、设备的两实体候选。[定位两实体提交](<../shared-service/docs/spec/position-effect-commit.md>)规定私存重算与事实顺序，[定位执行器](<../shared-service/docs/spec/water-position-executor.md>)规定单元派发和终态结算。[新鲜查询](<../shared-service/docs/spec/water-position-query.md>)规定定位后的平台及 Z 查询和两实体依赖刷新。[零位移推进](<../shared-service/docs/spec/water-position-advance.md>)规定单任务提交及最近定位提交索引。代码与验证见[加水定位候选](<../shared-service/docs/impl/water-position-transition.md>)、[两实体日志提交](<../shared-service/docs/impl/position-effect-commit.md>)、[单元派发实现](<../shared-service/docs/impl/water-position-executor.md>)、[新鲜查询实现](<../shared-service/docs/impl/water-position-query.md>)和[零位移实现](<../shared-service/docs/impl/water-position-advance.md>)。
- [加水取排液阀候选](<../shared-service/docs/spec/water-valve-transition.md>)定义固定阀参数、两实体预留与成功后的泵阶段进度。[阀两实体提交](<../shared-service/docs/spec/valve-effect-commit.md>)规定私存基值、事实关联与重放。[阀执行器](<../shared-service/docs/spec/water-valve-executor.md>)规定预留刷盘、命令派发和原终态结算。代码与验证见[阀候选实现](<../shared-service/docs/impl/water-valve-transition.md>)、[阀提交实现](<../shared-service/docs/impl/valve-effect-commit.md>)和[阀执行器实现](<../shared-service/docs/impl/water-valve-executor.md>)。
- [加水排液泵候选](<../shared-service/docs/spec/water-pump-transition.md>)规定针筒有限运动、精确余量、预算确认及抬针衔接。[泵两实体提交](<../shared-service/docs/spec/pump-effect-commit.md>)规定私存基值、事实关联与重放。[泵执行器](<../shared-service/docs/spec/water-pump-executor.md>)规定单元派发及成功结算。代码与验证见[排液泵候选实现](<../shared-service/docs/impl/water-pump-transition.md>)、[泵提交实现](<../shared-service/docs/impl/pump-effect-commit.md>)和[泵执行器实现](<../shared-service/docs/impl/water-pump-executor.md>)。
- [加水目标管排液驱动](<../shared-service/docs/spec/water-dispense-driver.md>)组织定位、版本查询、切阀、排液与抬针，复用各阶段执行器和事实提交。代码与验证见[阶段驱动说明](<../shared-service/docs/impl/water-dispense-driver.md>)。[完整加水驱动](<../shared-service/docs/spec/water-driver.md>)串联余液复用、按需取液、分批排液和父完成，代码与验证见[完整驱动说明](<../shared-service/docs/impl/water-driver.md>)。[单加水服务受理](<../shared-service/docs/spec/service-water.md>)规定显式工厂、纯前提检查和首次批次原子启动，代码与验证见[受理说明](<../shared-service/docs/impl/service-water.md>)。
- [加水余液批次与完成候选](<../shared-service/docs/spec/water-lifecycle-transition.md>)规定精确选量、预算占用及父完成依据，衔接目标管排液驱动。[生命周期提交](<../shared-service/docs/spec/water-lifecycle-commit.md>)规定私存重算、完成事件身份和重放。代码与验证见[生命周期候选说明](<../shared-service/docs/impl/water-lifecycle-transition.md>)和[生命周期提交说明](<../shared-service/docs/impl/water-lifecycle-commit.md>)。[取液批次准备](<../shared-service/docs/spec/water-intake-preparation.md>)规定固定水源的精确选量及库存依赖，代码与验证见[取液准备实现](<../shared-service/docs/impl/water-intake-preparation.md>)。[取液安全抬针](<../shared-service/docs/spec/water-intake-lift.md>)复用定位提交，直接推进取液阀阶段。代码与验证见[取液抬针实现](<../shared-service/docs/impl/water-intake-lift.md>)。[取液阀切换](<../shared-service/docs/spec/water-intake-valve.md>)规定安全高度切阀及取液泵阶段衔接。代码与验证见[取液阀说明](<../shared-service/docs/impl/water-intake-valve.md>)。[针筒取液候选](<../shared-service/docs/spec/water-intake-pump.md>)规定三实体预留、库存结算及可信内容增加。代码与验证见[取液泵候选说明](<../shared-service/docs/impl/water-intake-pump.md>)。[取液三实体提交](<../shared-service/docs/spec/intake-pump-effect-commit.md>)规定私存基值、事实结算及重放恢复。代码与验证见[取液提交说明](<../shared-service/docs/impl/intake-pump-effect-commit.md>)。[取液执行器](<../shared-service/docs/spec/water-intake-pump-executor.md>)规定三实体派发门禁及原终态结算，代码与验证见[执行器说明](<../shared-service/docs/impl/water-intake-pump-executor.md>)。
- [独立模拟单振荡](<../shared-service/docs/spec/runtime-shake-service.md>)规定 RACK 能力、参考及零步成功停止依据。[运行实现与验收](<../shared-service/docs/impl/runtime-shake-service.md>)已通过正式 CLI/MCP 完成、重启再执行及原 4 类回归。
- [单振荡服务受理](<../shared-service/docs/spec/service-shake.md>)规定显式工厂、受理前纯预检、原期限继续和名额保持。[实现与验证](<../shared-service/docs/impl/service-shake.md>)已通过实际 Pico 完成、等待查询及失败保留。
- [振荡首次预留原子启动](<../shared-service/docs/spec/shake-start.md>)规定从 Accepted 空进度开始，将开始状态、固定起点和在途单元同时刷盘。[实现与验证](<../shared-service/docs/impl/shake-start.md>)已通过实际 Pico 完整完成、同步失败保留及篡改拒绝。
- [振荡父动作完成提交](<../shared-service/docs/spec/shake-completion.md>)核对私存最后成功回程，保存动作结果并推进任务。[实现与验证](<../shared-service/docs/impl/shake-completion.md>)已通过实际 Pico 任务成功、后续动作交接及完整重放。
- [振荡循环、父完成与停留驱动](<../shared-service/docs/spec/shake-driver.md>)规定固定次数往返、原期限续跑及完成回执核对。[实现与验证](<../shared-service/docs/impl/shake-driver.md>)已通过实际 Pico 自动父完成、后续动作交接及同步失败保留。
- [振荡单元派发与停留推进](<../shared-service/docs/spec/shake-position-executor.md>)以振荡身份范围复用原设备执行核心，保存原事实并结算。[实现与验证](<../shared-service/docs/impl/shake-position-executor.md>)已通过模拟 Pico 往返、UNKNOWN 保留及完整重放。
- [振荡半程预留与循环进度](<../shared-service/docs/spec/shake-transition.md>)保存固定起点，按往程、停留和回程推进，并复用两实体事实结算。[实现与验证](<../shared-service/docs/impl/shake-transition.md>)已通过多循环往返、UNKNOWN 保留及完整重放。
- [RACK 查询与管理运动投影](<../shared-service/docs/spec/rack-state-commit.md>)将已保存查询及 RMOVE 终态发布到设备实体，复用私存重算与重放。[实现与验证](<../shared-service/docs/impl/rack-state-commit.md>)已通过往返、UNKNOWN 和真实文件整链重读。
- [模拟 RACK 运动](<../shared-service/docs/spec/simulated-rack.md>)接通振荡所需的能力、参考、查询与有限运动。[原始事实实现](<../shared-service/docs/impl/simulated-rack.md>)已通过字节及真实文件重读验证，业务状态由[RACK 投影](<../shared-service/docs/impl/rack-state-commit.md>)发布，并由[正式运行会话](<../shared-service/docs/impl/runtime-shake-service.md>)接入任务与 CLI/MCP。
- [模拟 Z 运动](<../shared-service/docs/spec/simulated-z.md>)提供抬针与下针的有限运动及原始事实，代码见[Z 运动实现](<../shared-service/docs/impl/simulated-z.md>)。
- [模拟 XY 定位](<../shared-service/docs/spec/simulated-xy.md>)检查平台版本与 Z 安全高度，并保存平台查询，代码见[XY 定位实现](<../shared-service/docs/impl/simulated-xy.md>)。
- [模拟双泵 PAR](<../shared-service/docs/spec/simulated-pump-parallel.md>)提供清洗的同板双泵执行与成员事实。代码入口见[双泵 PAR 实现](<../shared-service/docs/impl/simulated-pump-parallel.md>)。
- [振荡有限运动决策](<../shared-service/docs/spec/shake-motion.md>)固定往返起点、RACK 方向与实时版本。[运动核心](<../shared-service/docs/impl/shake-motion.md>)已接入持久化往返和[正式运行会话](<../shared-service/docs/impl/runtime-shake-service.md>)。
- [任务生命周期](<../shared-service/docs/spec/task-lifecycle.md>)。
- [启动ARM任务候选](<../shared-service/docs/spec/startup-arm-transition.md>)规定共享捕获、双实体预留、显式ARM节点及成功后重检，代码与验证见[候选实现](<../shared-service/docs/impl/startup-arm-transition.md>)。[ARM业务提交](<../shared-service/docs/spec/startup-arm-commit.md>)规定私存原预留重算、刷盘及恢复门禁，代码与验证见[原预留重放](<../shared-service/docs/impl/startup-arm-commit.md>)；[ARM端口执行](<../shared-service/docs/spec/startup-arm-executor.md>)规定预留先刷盘、原终态保存及成功结算，代码与Worker验证见[执行器实现](<../shared-service/docs/impl/startup-arm-executor.md>)。
- [启动父驱动](<../shared-service/docs/spec/startup-driver.md>)串联ARM及检查的完成、交接和暂停，代码与Worker验证见[父推进实现](<../shared-service/docs/impl/startup-driver.md>)。[单Start正式受理](<../shared-service/docs/spec/service-start.md>)复用本次已准备会话，代码与CLI/MCP验证见[受理实现](<../shared-service/docs/impl/service-start.md>)。任务级使能、可靠回零及混合计划按后续增量接入。
- [运行会话双板使能](<../shared-service/docs/spec/runtime-board-enable.md>)在确认停止和RECOVER后建立本次B1/B2使能基线，再刷新SYSTEM并ARM，代码与正式CLI重启验证见[准备器实现](<../shared-service/docs/impl/runtime-board-enable.md>)。
- [ARM成功许可投影](<../shared-service/docs/spec/arm-state-commit.md>)规定原生成功事实、当前门禁及私存重放匹配，代码与验证见[许可持久化](<../shared-service/docs/impl/arm-state-commit.md>)，供启动准备复用。
- [三泵状态与能力投影](<../shared-service/docs/spec/pump-state-commit.md>)建立新鲜参考及位置依据。代码与兼容验证见[三泵投影实现](<../shared-service/docs/impl/pump-state-commit.md>)。
- [平台与三轴状态投影](<../shared-service/docs/spec/platform-state-commit.md>)发布汇总与单轴明细，保存版本及未知候选。代码与验证见[平台投影实现](<../shared-service/docs/impl/platform-state-commit.md>)。[管理 XY/Z 结果投影](<../shared-service/docs/spec/platform-motion-commit.md>)建立运动依据，并保留未报告版本的未知性。代码见[运动投影实现](<../shared-service/docs/impl/platform-motion-commit.md>)。
- [三泵停止确认](<../shared-service/docs/spec/pump-stop-commit.md>)使用两板确认建立停止依据。代码入口见[停止确认实现](<../shared-service/docs/impl/pump-stop-commit.md>)。
- [管理针筒结果投影](<../shared-service/docs/spec/syringe-state-commit.md>)保存运动依据及液路内容失效，代码见[投影实现](<../shared-service/docs/impl/syringe-state-commit.md>)。[新模拟会话液路重置](<../shared-service/docs/spec/simulation-liquid-reset.md>)使用显式声明建立虚拟空针筒依据，代码与验证见[声明实现](<../shared-service/docs/impl/simulation-liquid-reset.md>)。
- [管理阀输出状态提交](<../shared-service/docs/spec/valve-state-commit.md>)建立液路输出依据，代码入口见[阀输出提交实现](<../shared-service/docs/impl/valve-state-commit.md>)。[阀能力状态投影](<../shared-service/docs/spec/valve-capability-commit.md>)从 CAPS 阀页建立当前输出能力，代码与验证见[能力投影实现](<../shared-service/docs/impl/valve-capability-commit.md>)。
- [持久化与日志保留](<../shared-service/docs/spec/persistence.md>)采用[连续不可变发布记录](<../shared-service/docs/spec/publication-chain.md>)。读取遵守[发布入口装配方案](<../shared-service/docs/spec/persistence.md#发布入口只读装配>)。代码入口见[连续发布链读取](<../shared-service/docs/impl/publication-chain.md>)。新目录使用[首次日志初始化](<../shared-service/docs/impl/initial-publication.md>)。日志重建见[只读重放](<../shared-service/docs/impl/journal-replay.md>)、[有界段读取](<../shared-service/docs/impl/journal-reader.md>)与[发布入口装配](<../shared-service/docs/impl/journal-publication.md>)。尾部处理见[证据验证](<../shared-service/docs/impl/journal-publication.md#尾隔离证据>)与[候选准备及维护记录](<../shared-service/docs/impl/tail-isolation.md>)。正常恢复的准备与发布见[完整前缀换代](<../shared-service/docs/impl/complete-publication.md>)。
- [恢复状态与提交](<../shared-service/docs/spec/recovery-state.md>)：任务中断、旧物理依据失效与预留保留。代码入口见[恢复候选](<../shared-service/docs/impl/recovery-state.md>)、[恢复记录提交](<../shared-service/docs/impl/recovery-commit.md>)和[状态交接](<../shared-service/docs/impl/recovery-handoff.md>)。启动依赖见[模拟日志恢复装配规格](<../shared-service/docs/spec/runtime-recovery.md>)与[恢复装配实现](<../shared-service/docs/impl/runtime-recovery.md>)。
- [任务日志查询](<../shared-service/docs/spec/task-log-query.md>)规定已刷盘边界、有界文件扫描及 CLI/MCP 分页入口。[读取核心、HTTP 及 CLI 用法](<../shared-service/docs/impl/task-log-query.md>)与[MCP 日志详情](<../dsh/docs/impl/README.md#任务日志详情>)已通过正式服务验收。
- [执行记录与诊断](<../shared-service/docs/spec/execution-records.md>)与[新鲜设备状态提交](<../shared-service/docs/spec/device-state-commit.md>)。能力依据见[模拟 CAPS](<../shared-service/docs/spec/simulated-capabilities.md>)、[阀控制](<../shared-service/docs/spec/simulated-valve.md>)与[能力查询代码](<../shared-service/docs/impl/simulated-capabilities.md>)。阀执行与事实入口见[阀控制实现](<../shared-service/docs/impl/simulated-valve.md>)。停止依据见[无活动 HALT](<../shared-service/docs/spec/idle-halt.md>)与[停止投影代码](<../shared-service/docs/impl/idle-halt.md>)。代码入口见[状态提交与重放](<../shared-service/docs/impl/device-state-commit.md>)。
- [运行目录与服务启动](<../shared-service/docs/spec/runtime-directory.md>)接入[恢复后的等待服务](<../shared-service/docs/spec/runtime-wait-service.md>)与[独立模拟 UV 服务](<../shared-service/docs/spec/runtime-uv-service.md>)及[单加水装配](<../shared-service/docs/spec/runtime-water-service.md>)。代码与验证见[单加水运行会话](<../shared-service/docs/impl/runtime-water-service.md>)。公共代码入口见[独立模拟 UV 服务](<../shared-service/docs/impl/runtime-uv-service.md>)、[等待分支](<../shared-service/docs/impl/wait-service-run.md>)、[显式只读 API](<../shared-service/docs/impl/read-only-service-run.md>)、[发现发布与原实例撤销](<../shared-service/docs/impl/discovery-publication.md>)和[异常退出后的旧发现退役](<../shared-service/docs/impl/stale-discovery-retirement.md>)。
- [Windows 平台适配](<../shared-service/docs/spec/windows-platform.md>)：原生文件、目录持有、[受控目录准备](<../shared-service/docs/impl/directory-preparation.md>)与[真实 Worker 首次发布](<../shared-service/docs/impl/first-publication.md>)。
- [服务配置与初始化](<../shared-service/docs/spec/configuration.md>)：[CLI 初始化](<../shared-service/docs/impl/runtime-initialization.md>)已接入新目录、候选配置和用途凭据。
- [独立模拟单添加](<../shared-service/docs/spec/runtime-add-service.md>)补齐 WATER 和双泵能力依据，并通过正式 CLI/MCP 执行添加。代码与验证见[添加运行会话](<../shared-service/docs/impl/runtime-add-service.md>)。
- [单添加服务受理](<../shared-service/docs/spec/service-add.md>)显式装配原添加驱动，按原期限继续清洗。代码与验证见[单添加受理说明](<../shared-service/docs/impl/service-add.md>)。
- [添加多批次](<../shared-service/docs/spec/add-multiple-batches.md>)统一累计预算和剩余量选取，串联各批及末次后清洗。代码与验证见[多批次说明](<../shared-service/docs/impl/add-multiple-batches.md>)。
- [滴定首次检查](<../shared-service/docs/spec/titration-inspection.md>)规定固定视觉会话、初始预算、项目资源门禁及可信余液的来源/目标选择，代码与验证见[首次检查实现](<../shared-service/docs/impl/titration-inspection.md>)。[滴定检查提交](<../shared-service/docs/spec/titration-inspection-commit.md>)规定原子启动、固定会话、单任务同步发布和完整重放，代码与结果见[持久化实现](<../shared-service/docs/impl/titration-inspection-commit.md>)。[滴定首次来源准备](<../shared-service/docs/spec/titration-intake-preparation.md>)按容量、库存和行程尽量取满并保存传输候选，代码与验证见[来源准备实现](<../shared-service/docs/impl/titration-intake-preparation.md>)。[滴定来源定位](<../shared-service/docs/spec/titration-source-position.md>)规定三阶段定位、准备查询锚点及原端口链复用，代码与Worker验证见[定位实现](<../shared-service/docs/impl/titration-source-position.md>)。[滴定来源取液阀](<../shared-service/docs/spec/titration-intake-valve.md>)复用原两实体阀链进入Aspirate/Pump，代码与验证见[取液阀实现](<../shared-service/docs/impl/titration-intake-valve.md>)。[滴定来源取液泵](<../shared-service/docs/spec/titration-intake-pump.md>)复用三实体库存预留及结算进入LiftAfter，代码与验证见[来源取液实现](<../shared-service/docs/impl/titration-intake-pump.md>)。[滴定取液后抬针](<../shared-service/docs/spec/titration-intake-lift.md>)复用原定位链进入Aspirate/Done，代码与验证见[抬针实现](<../shared-service/docs/impl/titration-intake-lift.md>)。[滴定首次目标准备](<../shared-service/docs/spec/titration-target-preparation.md>)以零选量和零预算预留保存目标机械传输，代码与验证见[目标准备实现](<../shared-service/docs/impl/titration-target-preparation.md>)。[滴定目标定位](<../shared-service/docs/spec/titration-target-position.md>)复用原运动、零推进和新鲜查询进入Target/Valve，代码与验证见[定位实现](<../shared-service/docs/impl/titration-target-position.md>)。[滴定目标排液阀](<../shared-service/docs/spec/titration-dispense-valve.md>)完成切阀后交接Vision/Done并保持空窗口，代码与验证见[排液阀实现](<../shared-service/docs/impl/titration-dispense-valve.md>)。[滴定视觉会话](<../shared-service/docs/spec/titration-vision-session.md>)规定独占连接、固定项目交付、有界就绪及模拟适配，代码与验证见[会话实现](<../shared-service/docs/impl/titration-vision-session.md>)。[可信视觉就绪记录](<../shared-service/docs/spec/vision-ready-observation.md>)规定专用写入口、私有事实索引和完整重放，代码与验证见[就绪记录实现](<../shared-service/docs/impl/vision-ready-observation.md>)。[首次机械就绪窗口](<../shared-service/docs/spec/vision-window-commit.md>)（[代码与验证](<../shared-service/docs/impl/vision-window-commit.md>)）规定专用实时提交、原事实重算及恢复关闭旧窗口。
- [滴定有限加液段候选](<../shared-service/docs/spec/titration-segment.md>)规定窗口消费、单泵单元、精确预算预留与完整成功确认，代码与验证见[有限段实现](<../shared-service/docs/impl/titration-segment.md>)。[有限段提交与派发](<../shared-service/docs/spec/titration-segment-commit.md>)规定专用预留、私存事实重算、实时连接发送门禁和完整重放，代码与验证见[派发实现](<../shared-service/docs/impl/titration-segment-commit.md>)。[后续窗口与连续段](<../shared-service/docs/spec/next-vision-window.md>)规定原加载连接、当前实体依据及完整段因果重算，代码与验证见[连续段实现](<../shared-service/docs/impl/next-vision-window.md>)。[补取纯准备](<../shared-service/docs/spec/titration-refill-preparation.md>)规定不足余液请求、精确取满及累计预算保持，代码与验证见[补取准备实现](<../shared-service/docs/impl/titration-refill-preparation.md>)。[补取请求登记](<../shared-service/docs/spec/titration-refill-commit.md>)规定专用实时入口、跨类别请求去重及私存重放，代码与验证见[补取登记实现](<../shared-service/docs/impl/titration-refill-commit.md>)。[补取来源机械链](<../shared-service/docs/spec/titration-refill-source.md>)规定累计预算、同来源余液、来源定位、阀泵取液及安全抬针的复用，代码与验证见[补取来源实现](<../shared-service/docs/impl/titration-refill-source.md>)。[补取返回目标](<../shared-service/docs/spec/titration-refill-target.md>)规定零选量机械传输、目标查询及切阀后的补取就绪状态。见[返回目标实现与验证](<../shared-service/docs/impl/titration-refill-target.md>)。[补取后窗口](<../shared-service/docs/spec/refill-vision-window.md>)以补取登记和返回切阀结算为依据发布新剂量纪元。预算耗尽后按[开始最终判断](<../shared-service/docs/spec/titration-final-review-start.md>)保存最后结算进度及期限，由[判断结算](<../shared-service/docs/spec/titration-final-review-resolution.md>)处理视觉结论或超时。确认终点后按[余液检查](<../shared-service/docs/spec/titration-residue.md>)判断是否进入收尾。空针筒经[终点后安全抬针](<../shared-service/docs/spec/titration-endpoint-lift.md>)后进入后置清洗或[默认滴定动作完成](<../shared-service/docs/spec/titration-completion.md>)。
- [滴加首次检查](<../shared-service/docs/spec/dropwise-inspection.md>)规定全动作均衡分份初始化、同来源余液复用及来源/目标阶段选择。代码与验证见[检查说明](<../shared-service/docs/impl/dropwise-inspection.md>)。
- [滴加启动与检查提交](<../shared-service/docs/spec/dropwise-inspection-commit.md>)规定原子开始、普通或锁定暂停、单任务提交与私存重放重算。代码与验证见[检查持久化说明](<../shared-service/docs/impl/dropwise-inspection-commit.md>)。
- [滴加来源批次准备](<../shared-service/docs/spec/dropwise-intake-preparation.md>)按整动作余量和可信分数余液选取补液批次，保留固定份下标与份内累计量。代码与验证见[补取准备说明](<../shared-service/docs/impl/dropwise-intake-preparation.md>)。
- [滴加来源准备提交](<../shared-service/docs/spec/dropwise-intake-commit.md>)通过静态生命周期分派重算补取量，保存设备及来源库存版本，支持同步发布与重放。代码与验证见[准备提交说明](<../shared-service/docs/impl/dropwise-intake-commit.md>)。
- [滴加来源定位](<../shared-service/docs/spec/dropwise-source-position.md>)复用抬针、平移、下针和新鲜查询，保留补取量及固定分份，进入来源阀阶段。代码与验证见[来源定位说明](<../shared-service/docs/impl/dropwise-source-position.md>)。
- [滴加来源取液阀](<../shared-service/docs/spec/dropwise-intake-valve.md>)在固定来源深度切换取液输出，保留分数余液和固定分份，成功进入取液泵阶段。代码与验证见[取液阀说明](<../shared-service/docs/impl/dropwise-intake-valve.md>)。
- [滴加来源取液泵](<../shared-service/docs/spec/dropwise-intake-pump.md>)在来源深度补取固定脉冲，分开结算新增库存体积和含分数余液的针筒内容，成功进入安全抬针阶段。代码与验证见[取液泵说明](<../shared-service/docs/impl/dropwise-intake-pump.md>)。
- [滴加取液后安全抬针](<../shared-service/docs/spec/dropwise-intake-lift.md>)保留补取体积和原分数余液，抬至安全高度后完成来源传输。代码与验证见[安全抬针说明](<../shared-service/docs/impl/dropwise-intake-lift.md>)。
- [滴加目标份内排液准备](<../shared-service/docs/spec/dropwise-target-preparation.md>)复用可信内容，按当前份剩余量、针筒内容的完整脉冲和行程选择本次排液并预留预算。代码与验证见[目标准备说明](<../shared-service/docs/impl/dropwise-target-preparation.md>)。
- [滴加目标准备提交](<../shared-service/docs/spec/dropwise-target-commit.md>)在私存和重放中重算份内排液量，同步发布单任务预算预留。代码与验证见[目标提交说明](<../shared-service/docs/impl/dropwise-target-commit.md>)。
- [滴加目标定位](<../shared-service/docs/spec/dropwise-target-position.md>)保留份内预算和可信内容，复用查询、抬针、平移及下针推进到目标阀阶段。代码与验证见[目标定位说明](<../shared-service/docs/impl/dropwise-target-position.md>)。
- [滴加目标排液阀](<../shared-service/docs/spec/dropwise-dispense-valve.md>)在目标深度切换排液输出，保留份内预算及可信内容，成功交接排液泵。代码与验证见[排液阀说明](<../shared-service/docs/impl/dropwise-dispense-valve.md>)。
- [滴加份内排液泵](<../shared-service/docs/spec/dropwise-dispense-pump.md>)按已预留选量实际排液，同时结算份内与累计用量、精确余液和目标预算。代码与验证见[排液泵说明](<../shared-service/docs/impl/dropwise-dispense-pump.md>)。
- [滴加排液后抬针](<../shared-service/docs/spec/dropwise-dispense-lift.md>)复用定位核心抬至安全高度，保留已结算份内用量、预算和精确余液。代码与验证见[抬针说明](<../shared-service/docs/impl/dropwise-dispense-lift.md>)。
- [滴加批次收尾](<../shared-service/docs/spec/dropwise-batch-finish.md>)固定整份成功结算的截止点，分别交接份内续批、下一份和后置清洗。代码与验证见[收尾说明](<../shared-service/docs/impl/dropwise-batch-finish.md>)。
- [滴加收尾提交](<../shared-service/docs/spec/dropwise-batch-commit.md>)将份内续批、下一份和后置清洗候选接入私存重算、同步发布及重放。代码与验证见[收尾提交说明](<../shared-service/docs/impl/dropwise-batch-commit.md>)。
- [滴加下一份准备与门控](<../shared-service/docs/spec/dropwise-next-portion.md>)携带原期限提前补取和定位，在下一份首次实际排液前检查，抵扣准备耗时。代码与验证见[下一份说明](<../shared-service/docs/impl/dropwise-next-portion.md>)。
- [滴加来源取液驱动](<../shared-service/docs/spec/dropwise-intake-driver.md>)复用共用阶段循环，连续完成来源定位、吸液和安全抬针，并保留前份期限。代码与验证见[取液驱动说明](<../shared-service/docs/impl/dropwise-intake-driver.md>)。
- [滴加目标连续排液](<../shared-service/docs/spec/dropwise-dispense-driver.md>)在目标定位和切阀后返回Waiting，按原期限续接实际排液和安全抬针。代码与验证见[排液驱动说明](<../shared-service/docs/impl/dropwise-dispense-driver.md>)。
- [滴加父动作完成](<../shared-service/docs/spec/dropwise-completion.md>)在零次后置清洗时保留可信余液，原子保存任务结果和液路完成记录。代码与验证见[完成提交说明](<../shared-service/docs/impl/dropwise-completion.md>)。
- [完整滴加驱动](<../shared-service/docs/spec/dropwise-driver.md>)串联检查、补取、固定分份排液、等待续接、可选后置清洗和父动作完成。代码与验证见[完整滴加说明](<../shared-service/docs/impl/dropwise-driver.md>)。
- [单滴加服务受理](<../shared-service/docs/spec/service-dropwise.md>)规定显式工厂、受理前纯检查、原期限继续及故障名额保留。代码与验证见[服务受理说明](<../shared-service/docs/impl/service-dropwise.md>)。
- [正式单滴加运行时](<../shared-service/docs/spec/runtime-dropwise-service.md>)规定滴加装配及真实CLI/MCP的23步、10份、后置清洗与重启累计库存验收。代码与结果见[滴加运行会话](<../shared-service/docs/impl/runtime-dropwise-service.md>)。
- [滴加后置清洗定位](<../shared-service/docs/spec/dropwise-post-clean-position.md>)在总量送满后复核空针筒，使用固定后置废液位定位至清洗取液阀阶段。代码与验证见[后置定位说明](<../shared-service/docs/impl/dropwise-post-clean-position.md>)。
- [滴加后置取液阀](<../shared-service/docs/spec/dropwise-post-clean-intake-valve.md>)在固定后置废液位切换取液输出，保持最终份及预算并进入清洗吸液阶段。代码与验证见[后置取液阀说明](<../shared-service/docs/impl/dropwise-post-clean-intake-valve.md>)。
- [滴加后置吸液与等待](<../shared-service/docs/spec/dropwise-post-clean-intake-pump.md>)按独立后置量结算清洗液库存，保存原期限并在到期后推进排液阀。代码与验证见[后置吸液说明](<../shared-service/docs/impl/dropwise-post-clean-intake-pump.md>)。
- [滴加后置排液阀](<../shared-service/docs/spec/dropwise-post-clean-dispense-valve.md>)在原等待到期后复核清洗液并切换后置排液输出，保持最终份和预算。代码与验证见[后置排液阀说明](<../shared-service/docs/impl/dropwise-post-clean-dispense-valve.md>)。
- [滴加后置双泵](<../shared-service/docs/spec/dropwise-post-clean-parallel-pump.md>)发送同板PAR排空清洗液并结算WATER库存，保持最终份和预算。代码与验证见[后置双泵说明](<../shared-service/docs/impl/dropwise-post-clean-parallel-pump.md>)。
- [滴加后置循环交接](<../shared-service/docs/spec/dropwise-post-clean-cycle.md>)在双泵成功后零发送地进入下一次取液阀，保持废液位深度和最终份预算。代码与验证见[循环交接说明](<../shared-service/docs/impl/dropwise-post-clean-cycle.md>)。
- [滴加后置连续驱动](<../shared-service/docs/spec/dropwise-post-clean-driver.md>)复用清洗核心串联全部后置阶段，原期限等待后继续并由父驱动完成。代码与验证见[后置驱动说明](<../shared-service/docs/impl/dropwise-post-clean-driver.md>)。
- [滴加末次抬针与正次数完成](<../shared-service/docs/spec/dropwise-post-clean-lift-after.md>)在最后一次清洗后抬至安全Z0，再保留最终份和预算完成父动作。代码与验证见[末次抬针说明](<../shared-service/docs/impl/dropwise-post-clean-lift-after.md>)。
- [完整添加驱动](<../shared-service/docs/spec/add-driver.md>)串联检查、前后清洗及多批取排液。代码与验证见[添加驱动说明](<../shared-service/docs/impl/add-driver.md>)。
- [添加启动与检查提交](<../shared-service/docs/spec/add-inspection-commit.md>)规定初始阶段选择、普通或锁定暂停，以及私存重算和重放。代码与验证见[检查提交说明](<../shared-service/docs/impl/add-inspection-commit.md>)。
- [添加目标排液驱动](<../shared-service/docs/spec/add-dispense-driver.md>)串联目标批次定位、查询、切阀、排液和安全抬针。代码与验证见[连续排液说明](<../shared-service/docs/impl/add-dispense-driver.md>)。
- [前置多循环交接](<../shared-service/docs/spec/pre-clean-cycle.md>)保持中间废液深度，末次抬针后才开始药品取液。代码与验证见[前置循环说明](<../shared-service/docs/impl/pre-clean-cycle.md>)。
- [添加前置清洗驱动](<../shared-service/docs/spec/pre-clean-driver.md>)完成固定全部循环至清洗 Done，再经原父推进交给来源取液。代码与验证见[前置连续驱动说明](<../shared-service/docs/impl/pre-clean-driver.md>)。
- [独立清洗初始定位](<../shared-service/docs/spec/standalone-clean-position.md>)定义独立父进度、清洗配置及检查到取液阀前的纯候选，沿用共用定位运动门禁。[定位预留与成功结算](<../shared-service/docs/spec/standalone-clean-position-transition.md>)规定单层在途、两实体提交及重放，已通过事实提交、同步故障与恢复验证。[定位执行器](<../shared-service/docs/spec/standalone-clean-position-executor.md>)已通过独立模拟 Pico 的纯推进、新鲜查询与单元派发。代码与验证见[定位说明](<../shared-service/docs/impl/standalone-clean-position.md>)、[提交说明](<../shared-service/docs/impl/standalone-clean-position-transition.md>)及[执行器说明](<../shared-service/docs/impl/standalone-clean-position-executor.md>)。
- [正式独立清洗运行时](<../shared-service/docs/spec/runtime-clean-service.md>)规定 6 类能力、原设备准备及 CLI/MCP 重启验收。代码与验证见[清洗运行会话](<../shared-service/docs/impl/runtime-clean-service.md>)。
- [单独立清洗服务受理](<../shared-service/docs/spec/service-clean.md>)规定显式 single_clean 能力、纯预检、原期限等待与父收尾。代码与验证见[服务受理说明](<../shared-service/docs/impl/service-clean.md>)。
- [独立清洗 Accepted 启动](<../shared-service/docs/spec/standalone-clean-start.md>)规定首次纯推进同时发布开始时间和 Lift，复用原位置草稿及重放。代码与验证见[启动说明](<../shared-service/docs/impl/standalone-clean-start.md>)。
- [独立清洗连续驱动](<../shared-service/docs/spec/standalone-clean-driver.md>)规定全部液路循环、原期限等待、末次抬针与父收尾交接。代码与验证见[连续驱动说明](<../shared-service/docs/impl/standalone-clean-driver.md>)。
- [独立清洗父动作收尾](<../shared-service/docs/spec/standalone-clean-completion.md>)规定完成结果、液路完成动作及任务成功或下一动作交接。代码与验证见[收尾说明](<../shared-service/docs/impl/standalone-clean-completion.md>)。
- [独立清洗末次抬针](<../shared-service/docs/spec/standalone-clean-lift-after.md>)规定最终安全高度、单层在途及零位移推进，成功进入未完成的 Done。代码与验证见[抬针说明](<../shared-service/docs/impl/standalone-clean-lift-after.md>)。
- [独立清洗循环交接](<../shared-service/docs/spec/standalone-clean-cycle.md>)规定非末次零发送推进、后续取液库存复核及各次液路循环。代码与验证见[循环说明](<../shared-service/docs/impl/standalone-clean-cycle.md>)。
- [独立清洗双泵](<../shared-service/docs/spec/standalone-clean-parallel-pump.md>)规定单层在途、WATER 精确占用及完整成功后的空针筒与 LiftAfter。代码与验证见[双泵说明](<../shared-service/docs/impl/standalone-clean-parallel-pump.md>)。
- [独立清洗首次排液阀](<../shared-service/docs/spec/standalone-clean-dispense-valve.md>)规定独立排液输出、单层在途及成功后的 ParallelDispense 阶段。代码与验证见[排液阀说明](<../shared-service/docs/impl/standalone-clean-dispense-valve.md>)。
- [独立清洗原期限等待](<../shared-service/docs/spec/standalone-clean-wait.md>)规定原截止时间、到期前零写入与到期后的单任务推进。代码与验证见[等待说明](<../shared-service/docs/impl/standalone-clean-wait.md>)。
- [独立清洗首次取液](<../shared-service/docs/spec/standalone-clean-intake-pump.md>)规定独立父进度、精确库存三实体提交与 Settle 原期限保存，代码与验证见[独立取液说明](<../shared-service/docs/impl/standalone-clean-intake-pump.md>)。
- [清洗取液共用准备](<../shared-service/docs/spec/clean-intake-preparation.md>)提取机械、精确计量和库存门禁，为独立清洗复用原取液实现。代码与验证见[共用准备说明](<../shared-service/docs/impl/clean-intake-preparation.md>)。
- [独立清洗首次取液阀](<../shared-service/docs/spec/standalone-clean-intake-valve.md>)规定独立输出、废液位门禁和原阀两实体派发。代码与验证见[取液阀说明](<../shared-service/docs/impl/standalone-clean-intake-valve.md>)，已通过实际模拟 Pico 从定位到 Aspirate 及完整重放。
- [清洗共用核心](<../shared-service/docs/spec/clean-driver-core.md>)统一阶段循环、原期限等待及版本核对。代码与验证见[清洗核心说明](<../shared-service/docs/impl/clean-driver-core.md>)。
- [添加后置清洗驱动](<../shared-service/docs/spec/post-clean-driver.md>)组织液路循环、原期限等待和末次抬针。代码与验证见[后置连续驱动说明](<../shared-service/docs/impl/post-clean-driver.md>)。
- [添加来源取液驱动](<../shared-service/docs/spec/add-intake-driver.md>)串联来源定位、查询、切阀、取液和安全抬针，返回目标准备所需状态。代码与验证见[连续取液说明](<../shared-service/docs/impl/add-intake-driver.md>)。
- [取排液阶段共用核心](<../shared-service/docs/spec/dispense-driver-core.md>)统一传输阶段循环，由专用上下文与执行器固定装配。代码与验证见[共用核心说明](<../shared-service/docs/impl/dispense-driver-core.md>)。
- [添加父动作收尾](<../shared-service/docs/spec/add-completion.md>)规定零次和完成清洗两条路径、任务及液路原子完成，以及动作结果重放。代码和验证见[父动作收尾说明](<../shared-service/docs/impl/add-completion.md>)。
- [清洗循环共用检查](<../shared-service/docs/spec/clean-cycle-core.md>)核对循环交接现场与当前清洗液库存，具体策略由专用上下文捕获。代码与验证见[循环核心说明](<../shared-service/docs/impl/clean-cycle-core.md>)。
- [添加后置循环交接](<../shared-service/docs/spec/post-clean-cycle.md>)规定单任务交接、清洗液来源切换及连续液路循环。代码和验证见[循环交接说明](<../shared-service/docs/impl/post-clean-cycle.md>)。
- [添加后置末次抬针](<../shared-service/docs/spec/post-clean-lift-after.md>)规定安全高度、完整来源依赖及原两实体定位流程。代码和验证见[后置抬针说明](<../shared-service/docs/impl/post-clean-lift-after.md>)。
- [添加后置清洗双泵](<../shared-service/docs/spec/post-clean-parallel-pump.md>)规定独立后置双泵、WATER 库存结算及原 3 个观测。代码和验证见[后置双泵说明](<../shared-service/docs/impl/post-clean-parallel-pump.md>)。
- [添加后置清洗排液阀](<../shared-service/docs/spec/post-clean-dispense-valve.md>)规定已填充清洗液门禁、独立后置输出及原两实体流程。代码和验证见[后置排液阀说明](<../shared-service/docs/impl/post-clean-dispense-valve.md>)。
- [添加后置清洗取液与等待](<../shared-service/docs/spec/post-clean-intake-pump.md>)规定独立后置量、三实体库存结算和原期限等待。代码和验证见[后置取液说明](<../shared-service/docs/impl/post-clean-intake-pump.md>)。
- [添加后置清洗取液阀](<../shared-service/docs/spec/post-clean-intake-valve.md>)规定独立后置阀参数、已用预算门禁和原两实体发送流程，代码和验证见[后置取液阀说明](<../shared-service/docs/impl/post-clean-intake-valve.md>)。
- [添加后置清洗定位](<../shared-service/docs/spec/post-clean-position.md>)规定独立后置配置、已用预算门禁及原定位与查询流程，代码和验证见[后置定位说明](<../shared-service/docs/impl/post-clean-position.md>)。
- [添加首次批次收尾](<../shared-service/docs/spec/add-batch-finish.md>)规定已送批次的 Source/PostClean 分派及单任务提交，代码和验证见[收尾说明](<../shared-service/docs/impl/add-batch-finish.md>)。
- [添加排液后安全抬针](<../shared-service/docs/spec/add-dispense-lift.md>)规定已用预算和空针筒门禁、安全抬针及原定位提交，代码和验证见[抬针说明](<../shared-service/docs/impl/add-dispense-lift.md>)。
- [添加首次目标排液泵](<../shared-service/docs/spec/add-dispense-pump.md>)规定药品排液、预算结算与共用泵发送流程，代码和验证见[排液泵说明](<../shared-service/docs/impl/add-dispense-pump.md>)。
- [添加首次目标排液阀](<../shared-service/docs/spec/add-dispense-valve.md>)规定共用目标上下文、目标切阀及原两实体流程，代码和验证见[排液阀说明](<../shared-service/docs/impl/add-dispense-valve.md>)。
- [添加首次目标管定位](<../shared-service/docs/spec/add-target-position.md>)规定药品内容与预算门禁、目标三阶段运动及原查询发送流程，代码和验证见[目标定位说明](<../shared-service/docs/impl/add-target-position.md>)。
- [添加首次目标批次准备](<../shared-service/docs/spec/add-target-preparation.md>)规定安全抬针后的目标传输、预算预留及单任务提交，代码与验证见[目标准备说明](<../shared-service/docs/impl/add-target-preparation.md>)。
- [添加取液后安全抬针](<../shared-service/docs/spec/add-intake-lift.md>)规定已确认药品内容的 Z 安全抬针、两实体提交及发送流程，代码和验证见[抬针说明](<../shared-service/docs/impl/add-intake-lift.md>)。
- [添加首次来源取液泵](<../shared-service/docs/spec/add-intake-pump.md>)规定网格来源取液的精确计量、三实体提交及发送流程，代码和验证见[取液泵说明](<../shared-service/docs/impl/add-intake-pump.md>)。
- [添加首次取液阀](<../shared-service/docs/spec/add-intake-valve.md>)规定来源共用上下文、切阀候选及两实体发送流程，代码与验证见[添加取液阀说明](<../shared-service/docs/impl/add-intake-valve.md>)。
- [添加准备提交说明](<../shared-service/docs/impl/add-intake-commit.md>)说明首次来源准备的单任务同步发布、私存重算与恢复验证。[添加来源定位](<../shared-service/docs/spec/add-source-position.md>)规定网格来源三阶段定位及原发送流程的装配，代码与验证见[来源定位说明](<../shared-service/docs/impl/add-source-position.md>)。
- [液路状态与前置清洗](<../shared-service/docs/spec/liquid-path-state.md>)。[添加检查](<../shared-service/docs/spec/add-inspection.md>)规定空针筒门禁、来源跳过及前置清洗选择，代码与验证见[添加检查实现](<../shared-service/docs/impl/add-inspection.md>)。[前置清洗定位](<../shared-service/docs/spec/clean-position.md>)规定共用运动核心及废液位阶段，代码与验证见[清洗定位说明](<../shared-service/docs/impl/clean-position.md>)。[清洗定位预留与结算](<../shared-service/docs/spec/clean-position-transition.md>)规定单元、两级在途及完整成功事实，代码与验证见[清洗候选说明](<../shared-service/docs/impl/clean-position-transition.md>)。[清洗纯进度提交](<../shared-service/docs/spec/clean-position-advance.md>)规定检查、零位移及私存重算，代码与验证见[清洗推进说明](<../shared-service/docs/impl/clean-position-advance.md>)。[清洗新鲜查询](<../shared-service/docs/spec/clean-position-query.md>)规定定位后的资源版本刷新，代码与验证见[清洗查询说明](<../shared-service/docs/impl/clean-position-query.md>)。[清洗发送执行器](<../shared-service/docs/spec/clean-position-executor.md>)规定定位派发、纯进度与查询的执行入口，代码与验证见[清洗发送链](<../shared-service/docs/impl/clean-position-executor.md>)。[清洗取液阀](<../shared-service/docs/spec/clean-intake-valve.md>)规定废液位切阀及两实体候选，代码与验证见[清洗取液阀说明](<../shared-service/docs/impl/clean-intake-valve.md>)。[清洗阀提交](<../shared-service/docs/spec/clean-valve-commit.md>)规定私存工厂重算与重放，代码与验证见[清洗阀持久化说明](<../shared-service/docs/impl/clean-valve-commit.md>)。[清洗阀发送](<../shared-service/docs/spec/clean-valve-executor.md>)规定固定身份范围与共同发送流程，代码与验证见[清洗阀发送链](<../shared-service/docs/impl/clean-valve-executor.md>)。[清洗取液泵](<../shared-service/docs/spec/clean-intake-pump.md>)规定清洗量、库存及固定等待截止时间，代码与验证见[清洗取液泵说明](<../shared-service/docs/impl/clean-intake-pump.md>)。[清洗取液提交](<../shared-service/docs/spec/clean-intake-pump-commit.md>)已接入三实体重算、期限重放及恢复，见[持久化说明](<../shared-service/docs/impl/clean-intake-pump-commit.md>)。[清洗取液发送](<../shared-service/docs/spec/clean-intake-pump-executor.md>)规定固定清洗身份、来源选择及共同三实体发送流程，代码与验证见[清洗取液发送链](<../shared-service/docs/impl/clean-intake-pump-executor.md>)。[清洗原期限等待](<../shared-service/docs/spec/clean-wait.md>)规定到期判定、任务纯进度提交及私存重算，代码与验证见[清洗等待说明](<../shared-service/docs/impl/clean-wait.md>)。[清洗排液阀](<../shared-service/docs/spec/clean-dispense-valve.md>)规定排液输出、阶段分派及来源依赖保持，代码与验证见[清洗排液阀说明](<../shared-service/docs/impl/clean-dispense-valve.md>)。[清洗双泵候选](<../shared-service/docs/spec/clean-parallel-pump.md>)规定同板 PAR、成员事实及 WATER 库存占用。代码及验证见[双泵候选说明](<../shared-service/docs/impl/clean-parallel-pump.md>)。[清洗双泵提交](<../shared-service/docs/spec/clean-parallel-pump-commit.md>)规定原事实关联、三实体私存重算及完整重放。代码与验证见[双泵持久化说明](<../shared-service/docs/impl/clean-parallel-pump-commit.md>)。[双泵发送执行器](<../shared-service/docs/spec/clean-parallel-pump-executor.md>)规定预留刷盘后的同板派发及三个原观测保存。代码与验证见[双泵发送说明](<../shared-service/docs/impl/clean-parallel-pump-executor.md>)。[末次抬针](<../shared-service/docs/spec/clean-lift-after.md>)规定默认单循环的安全高度、来源依赖保持及清洗子阶段完成。代码与验证见[末次抬针说明](<../shared-service/docs/impl/clean-lift-after.md>)。[清洗完成后推进父添加](<../shared-service/docs/spec/clean-parent-advance.md>)规定 done 到 Source 的单任务交接。代码与验证见[父添加推进说明](<../shared-service/docs/impl/clean-parent-advance.md>)。[添加首次来源准备](<../shared-service/docs/spec/add-intake-preparation.md>)规定网格来源、精确选量及取液子进度。代码与验证见[添加来源准备说明](<../shared-service/docs/impl/add-intake-preparation.md>)。[添加来源准备提交](<../shared-service/docs/spec/add-intake-commit.md>)规定闭合事件、私存完整重算及重放。

## 固件依据与工具

- [固件构建、部署与回退](<../firmware/docs/spec/build-deployment.md>)。
- [外围硬件资源与接口](<../firmware/docs/spec/peripheral-hardware.md>)。
- [原固件研究](<../firmware/docs/spec/firmware-review.md>)。
- [注射泵速度参数标定](<../firmware/docs/impl/pump-speed-calibration.md>)。

## 归属规则

每个文档目录都采用 intent、spec、impl 三层。单组件内容在所属组件维护，跨组件共同遵守的契约在根目录维护。混合文档按职责拆分，其他位置通过引用使用。

文档只保存当前有效内容，历史由 Git 管理。完整工作约定见[项目约定](<../AGENTS.md>)。
