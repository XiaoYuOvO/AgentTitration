# 审查修复分批实施与验收

本计划落实[综合审查结论](final-review.md)。开发版直接替换规格与数据契约，不考虑向后兼容。执行批次提交到 `dsh`，每批先核对并提交所属规格和跨层引用，再修改代码、按正常入口验证并单独提交实现。下表规定各批的验收条件，交付记录列于文末。

| 批次与依赖 | 需要更新的规格与契约 | 涉及的实现模块 | 本批验收条件 |
|---|---|---|---|
| A　计划准入与处置契约，首先提交 | [计划契约](../docs/spec/plan-contract.md)、[客户端访问](../docs/spec/client-access.md)、[服务契约](../shared-service/docs/spec/service-contracts.md)、[计划工作区](../dsh/docs/spec/plan-workspace.md)、[MCP 工具](../dsh/docs/spec/mcp-tools.md) | contracts、计划分析、服务预览与受理、DSH 草稿运行及回执 | 明确修订、实例、模式、执行身份、时刻及稳定条目标识。每项能定位步骤或资源，说明原因、解决办法、处置角色和可用入口。列全可独立判断项及依赖上游的待复检项。只读校验与同次复检占用、启动、重复投递和运行期故障均有明确结果。 |
| B　库存、来源与初始化，对应 1、9 | [实验数据](../docs/spec/lab-data.md)、[持久化与恢复](../shared-service/docs/spec/persistence-and-recovery.md)、[液路与清洗](../shared-service/docs/spec/liquid-path-and-cleaning.md) | 目录与业务日志、初始化发布、库存预留结算、运行快照、停机查询、添加与清洗查源 | 空目录在 DSH 登记来源和余量后可执行；下调余量应拒绝超量；原孔换瓶后预览、添加与清洗都选新瓶；重启余额一致，新增来源有预留时阻止停机。任务保留原快照。异步初始化冻结输入，重复初始化保全原件。 |
| C　布局、孔心和毫米标定，对应 2、7、10 的孔位部分 | [毫米布局](../docs/spec/lab-data.md)、[校准与坐标](../docs/spec/workbench-calibration.md)、[数值契约](../docs/spec/numeric-contract.md)、[实验数据面板](../dsh/docs/spec/lab-data-panel.md) | 布局编辑与导入、XLSX、阵列求解、废液绑定、XY 采集、轴标定、孔位图及登记面板 | 普通编辑、采集发布和两种导入均重算同一 XY；保留独立工作位与并发新增字段，同字段双改报告冲突。验证三点台架、两点试管架、独立校验孔、半步、越界及单轴重发；采集证据分轴绑定。切架与超时重试显示正确对象和请求号。 |
| D　运动证据与固件，对应 4、6、7 的模拟运动部分 | [停止与运动许可](../docs/spec/at1-control.md)、[设备模拟](../shared-service/docs/spec/simulated-device.md)、[移动与定位](../shared-service/docs/spec/transfer-and-position.md)、[Pico 固件](../firmware/docs/spec/pico-firmware.md) | 位置查询、横移与抬针、任务启动和校准使能、模拟 Pico、固件相对运动与早停 | 主机模拟及裸 Pico 完成抬针、横移和结算；缺停机依据禁止横移。模拟 HOME 后可点动。两方向切板及紧接的 start 用本次 SYSTEM。相对 PMOVE 覆盖正常、行程受限、发出前及发出后早停。现场 Z 归零行程调节按用户决定暂缓。 |
| E　交接、校准恢复与人工确认，对应 3、5、10 的读回部分，使用 A 的问题标识 | [服务校准](../shared-service/docs/spec/workbench-calibration.md)、[人工核对](../docs/spec/reconciliation.md)、[服务运行](../shared-service/docs/spec/runtime-and-discovery.md)、[DSH 校准](../dsh/docs/spec/workbench-calibration.md) | 配置与交接日志、设备准备、只读补核、点动结案、重连和 HOLD、校准管理界面 | 原目录启用新配置可交接。DSH 确认当前下限可排空；上端参考或下限变化使确认失效。满足排空条件时准备阶段自动登记，提交缺记录只读板补核。过期结果保留未知量，两板停稳、无在途、许可关闭后由现场人员登记各资源观察；确认整组步骤后执行，泵上端零点暂停人工点动与确认。中断保留证据，剩余步骤重新确认。重启、丢回复、跨板无关结果及存储故障可查原编号；候选配置须完成 SYNC 和四轴 CAPS。读回相同不造成客户端互相失效。 |
| F　全计划校验、受理与 DSH 工作流，对应新增 P0、8、10，集成 B 至 E | 以 A 为公共契约，核对[动作与任务](../shared-service/docs/spec/command-and-task-lifecycle.md)、[滴定预算](../shared-service/docs/spec/titration-budget-and-resume.md)、[单 Agent 实验](../dsh/docs/spec/single-agent-experiment-cycle.md) | 计划推演与容量/水源/视觉预算、共享服务串行受理、MCP 错误和重试、DSH 计划页及问题处置页、库存表单 | 同计划缺水源、排空点确认和孔位标定时，两端报告相同条目；逐项进入真实表单、提交、返回复检。设备公共问题跨计划共用。手动通过后条件相同，Agent 可启动并走完已支持动作；库存下降、占用或断连各给出变化及入口。明确拒绝可安全重试，未知回执按原编号复核，并发只受理一个任务。 |
| G　诊断、规范和资料，对应 11、12，随各批核对文档 | [领域模型](../docs/spec/typescript-domain-model.md)、[工程交付](../docs/spec/engineering-delivery.md)、[验收依赖](../docs/spec/implementation-plan.md)、[文档入口](../docs/README.md) | 摘要适配、协议枚举与分派表、启动诊断、脚本、词条、DSH 工具与 skill、暂存的八份文档 | 根工程与 DSH 类型检查、本轮 lint、受影响测试及当前文档引用通过；启动错误保留结构化原因和清理异常；脚本可配置 CLI 和地址。核对术语、可选深度、设备级准入；历史测量与当前准入清楚区分。已有无关问题另记。 |
| H　现场数据切换，依赖涉及格式的批次 | 采用 B、C、E 发布的数据格式及[数值契约](../docs/spec/numeric-contract.md) | 由负责格式的编码 Agent 独立手动迁移现场目录 | 停服，在活动目录外保留可恢复副本，独立转换继续运行所需的现场配置、孔位、标定和来源库存。核对各工作位整数目标、库存来源和余量依据，未知保留未知。旧错误、归零依据、任务及预留历史留在原件。现场人员在恢复设备时重新归零。DSH 宿主配置、账号与扩展保持可用。模拟验收使用独立运行目录。 |
| I　DSH 视觉审阅与全流程模拟，依赖全部实现 | [单会话验收](../dsh/docs/impl/experiment-cycle-acceptance.md)、[受管视觉联调](../docs/spec/managed-vision-acceptance.md)、[录像与裸板复现](../shared-service/docs/impl/managed-vision-acceptance.md) | 构建后的 DSH、Agent 预设、共享服务、裸 Pico 模拟板模式、受管视觉进程与结果 | 逐页在实际 DSH 查看布局和操作路径，检查长文本、按钮对齐、滚动、反馈、处置后返回；新增缺陷修复复核，既有问题单列待改。通过 DSH 登记亚硫酸钠、高锰酸钾及所需清洗来源，让官方 DeepSeek-V41-Flash 创建并保存草稿，再执行指定修订。使用用户给定的 record.mp4 和 kmno4.json，在已连接 Pico 的模拟板模式完成视觉滴定和结果分析。留存模型与模式、计划修订、任务编号、视觉终点、确认量、库存结算及 Agent 分析。 |

B、C、D 的独立模块可并行。E 与 D 共享的运动入口由 D 维护，E 调用其公共能力。共用契约按条目协调，串口和现场运行目录由一方独占。每项功能首次关键验证计入轮次，三轮仍失败时暂停该功能并与用户协商；其余批次按依赖继续。

## 交付核对

| 批次 | 实现与验收 |
|---|---|
| A、F | 统一准入与库存占用 `f8aa7a1d`、DSH 指定修订和人工恢复 `8955e375`、`21b155b0`、`da4a522b`、组合缺项 `66ddcff6`。管理端以 MCP 身份预检与实际 MCP 返回相同的独立缺项；受理后锁定原计划资源，服务重启能按原编号查回受理证据。现场校准摘要已接入问题页。 |
| B、C | 库存登记与业务回放 `eea49ba5`，毫米定位、导入及分轴校准 `8e764c3c`、`eb6219b8`。新 DSH 会话从空供液格位登记试剂并实际执行；现场迁移逐点核对了 23 个整数目标。 |
| D、E、G | 运动及固件 `bdf856f5`、`57430ed2`，诊断 `99b5e19d`，校准恢复 `b732a016`、`64ac014a`。固件测试 42 项通过，独立模拟现场走通原点动观察、整组确认、泵上端确认和证据回读。生产构建、两套 TypeScript 检查及 101 份当前文档的链接检查通过。lint 为 0 错误、308 项复杂度警告。 |
| H | 现场四类数据已切换，原件与哈希在活动目录外保留；验收提交 `c121f14a`。见[迁移核对](field-migration.md)。 |
| I | 桌面与窄窗口实际操作见[视觉审阅](dsh-visual-review.md)，原有排版及提示另见[既有问题](pre-existing-ui.md)。首次视觉初始化错误及恢复死锁分别定位，修复后从试剂登记重跑，DeepSeek 创建和执行修订 1，完成视觉终点、余液处置及分析。见[裸 Pico 模拟滴定验收](dsh-pico-titration-acceptance.md)。 |

现场实际归零、实泵计量和实物药液测量由现场安排。裸 Pico 试验覆盖模拟板、指定录像、正式视觉客户端和实际 DSH 模型会话。
