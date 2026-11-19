# 共享上位机服务实现状态

M1-G0 与[M1-G1](<../../../docs/impl/m1-g1-acceptance.md>)已通过。正式独立服务的8类装配与验证入口见[单Start服务](<service-start.md>)，CLI/MCP 已核对任务、权威日志分页及重启后查询。枚举与静态分派、Axis、执行上下文及原生内存登记的代码入口见[领域对象与执行上下文实现](<domain-objects-and-contexts.md>)。内部错误产生点、有限联合与自动检查见[错误边界实现](<error-code-boundaries.md>)。13 项硬超限函数的拆分、复用与验证入口见[复杂度治理实现](<complexity-reduction.md>)。

## 公共契约

- [公共模型](<../../../contracts/src/index.ts>)覆盖计划、原生参数、布局、来源、运行身份和日志记录。
- [模拟配置](<../../../contracts/src/simulation.ts>)保留未知输出和无参考变体。
- [完整模拟快照](<../../../contracts/src/simulation-snapshot.ts>)固定布局、来源、标定、动作、绑定与全部资源配置。
- [快照校验模型](<../../../contracts/src/snapshot-validation.ts>)定义计划上限与 7 类语义错误。错误保留原字段的 JSON Pointer。
- [计划分析模型](<../../../contracts/src/plan-analysis.ts>)定义完整成功结果与 8 类错误。精确量使用整数文本或比例。受理上下文保存调用方注入的身份与时间。
- [动作进度](<../../../contracts/src/action-progress.ts>)定义 9 类动作的阶段与身份。[清洗与取排液进度](<../../../contracts/src/action-subprogress.ts>)分别保存选定脉冲与确认脉冲。
- [滴定进度](<../../../contracts/src/titration-progress.ts>)分别保存已受理加液段与补取请求。最终判断保存期限与结论。
- [执行单元](<../../../contracts/src/execution-unit.ts>)区分设备与 PAR 描述，固定成员数量与下标。[成员影响](<../../../contracts/src/journal-schema.ts>)用显式空目的地表示无设备影响。
- [任务状态与暂停](<../../../contracts/src/task-state.ts>)定义 9 个状态与处置操作子集。锁定暂停和预算耗尽分别限制恢复操作。
- [非视觉决策](<../../../contracts/src/action-decision.ts>)覆盖设备、并行、等待、完成与暂停。完成决策在结构校验后核对结果进度与下一进度同值。
- [视觉项目](<../../../contracts/src/vision-project.ts>)区分输入与已展开的固定内容。模型快照分别保存原标签 ID 和类别索引。
- [受理资源](<../../../contracts/src/task-acceptance-resources.ts>)固定项目版本、模型标签与批次浓度。未知浓度和原单位保留。
- [模拟任务](<../../../contracts/src/simulation-task.ts>)保存固定计划、动作身份、预算与在途单元。资源包字段可省略，旧记录保持原样。
- [本地任务提交](<../../../contracts/src/task-commit.ts>)定义任务受理、管理和纯进度的闭合草稿与记录。任务创建仅由受理完成，分别保存原计划和固定任务。
- [模拟业务提交](<../../../contracts/src/simulation-commit.ts>)统一任务、设备和库存。初始化保存声明及完整快照。UV 的 advance 分支使用三实体替换；[定位 position 分支](<position-effect-commit.md>)使用任务、设备两实体替换。reserve、settle 分别保存事实输入与单成员结算键。[position_advance](<water-position-advance.md>)只替换零位移任务，私存重算当前设备前提。[阀提交](<valve-effect-commit.md>)使用任务、设备两实体替换，并保存原液路基值。[泵提交](<pump-effect-commit.md>)保存排液前基值，重算预算和针筒余量后发布两实体。
- [模拟库存](<../../../contracts/src/inventory.ts>)分开保存余额、预留和未知影响。未知余额为 null，旧余额与原批次保留为候选。
- [物理已知性](<../../../contracts/src/physical-state.ts>)逐项保存当前值、证据和旧候选。[液路模型](<../../../contracts/src/liquid-path.ts>)分开保存针筒内容、阀输出、来源及跳过依据。
- [模拟设备](<../../../contracts/src/simulation-device.ts>)包含 8 类资源、12 类能力和完整液路。主机状态版本与协议版本分别维护。
- [服务操作模型](<../../../contracts/src/service-requests.ts>)关联提交、预览、任务查询和请求查询的输入输出。任务视图投影已提交状态；创建结果与执行结果分别保存。
- [HTTP 模型](<../../../contracts/src/service-http.ts>)定义闭合请求与响应。响应包含 data 或 error 中恰好一项，写响应另保存请求标识及登记状态。
- [公共端口](<../../src/ports/index.ts>)定义设备、文件、存储、请求登记、服务应用、时钟及独立进程接口。
- [M1 设备观测](<../../../contracts/src/device-observation.ts>)为当前原生子集提供闭合观测与日志 Schema。终态覆盖有限泵运动、阀输出、查询、许可准备、无活动 HALT 与 RECOVER。其他原生命令保留明确拒绝分支。

[输入校验器](<../../../contracts/src/validation.ts>)保留原输入，关闭类型转换、字段删除与自动缺省值。计划静态分析校验容量、精确步长和配置上限。[快照组合校验](<../../src/infrastructure/simulation/snapshot-validation.ts>)依次检查结构、内容哈希与领域规则。

## 已接入模块

- [数值规则](<../../src/domain/numeric.ts>)处理精确纳升、毫秒、比例量化和分份。[轴量化](<../../src/domain/axis-quantization.ts>)处理正负半脉冲与精确误差。[加液额度](<../../src/domain/dose-allowance.ts>)区分名义量与可提交请求。
- [固定计划构造](<../../src/domain/fixed-plan.ts>)填入规定缺省值，并复制全部嵌套对象。修改外部输入不会改变已构造的计划。
- [计划静态分析](<../../src/domain/plan-analysis.ts>)覆盖 9 类动作的数值、引用与累计容量。目标累计液量按请求纳升计算，液体分析保存标定身份和名义量比例。错误按原字段汇总。
- [初始输送预算](<../../src/domain/initial-task-budgets.ts>)为 5 类液体动作构造独立额度。预算保留请求纳升与标定身份，已用和预留脉冲初始为 0。UV 额度与目标管容量分开。
- [完整项目预检](<../../src/domain/task-acceptance-resources.ts>)复用静态分析，检查固定项目、所属模型标签和来源浓度。[项目规则](<../../src/domain/vision-project-validation.ts>)检查精确时长、样品量与批次适用声明。结果按首次引用顺序深复制所需资源。
- [资源输入校验](<../../src/infrastructure/simulation/task-resource-input.ts>)检查结构、整包规范编码与各项目哈希。[受理资源组合](<../../src/infrastructure/simulation/task-acceptance-resources.ts>)先验证计划和完整快照，再调用纯门禁。重算哈希后，失效引用仍被拒绝。
- [等待受理构造](<../../src/application/tasks/task-acceptance.ts>)使用注入身份与时间，保存原计划、固定计划和独立空资源包。[模拟受理准备](<../../src/infrastructure/simulation/task-acceptance.ts>)先验证完整快照。该入口保持全等待范围。
- [完整资源候选](<../../src/application/tasks/task-acceptance.ts>)将固定计划、引用资源与初始预算装入任务。[资源候选准备](<../../src/infrastructure/simulation/resource-task-acceptance.ts>)先验证快照与资源输入。候选覆盖 9 类动作。服务默认准入全等待与单 UV，单加水须[显式装配](<service-water.md>)。
- [动作基类与上下文](<../../src/application/actions/action-command.ts>)关联动作描述与进度，向动作提供深只读实体和已刷盘事实。[固定任务位置解析](<transfer-location.md>)从来源、目标管和废液位得到轴步数。[定位阶段决策](<transfer-position.md>)复核当前状态，生成抬针、平移、下针及返回安全高度候选。[加水定位预留与结算](<water-position-transition.md>)装配完整单元并构造任务、设备两实体候选。
- [动作注册表](<../../src/application/actions/action-registry.ts>)在构造时复制并冻结 Wait 与 UV 实例表，按动作成员保持参数与进度关联。当前实现为 [WaitAction](<../../src/application/actions/wait-action.ts>) 和 [UvAction](<../../src/application/actions/uv-action.ts>)，其余动作返回未实现错误。
- [振荡有限运动核心](<shake-motion.md>)已提供固定起点往返的纯候选、RACK 当前前提与版本检查。[持久化往返](<shake-transition.md>)已接入固定起点、半程预留、停留到期和完整循环结算。[正式单元派发](<shake-position-executor.md>)已通过模拟 Pico 往返、原始 UNKNOWN 和整链重放。[Accepted 原子启动](<shake-start.md>)已将开始状态、固定起点及在途随首个预留发布。[完整振荡驱动](<shake-driver.md>)已接通固定次数、零停留、原期限续跑及自动父完成；[父完成提交](<shake-completion.md>)发布动作结果、任务成功及后续动作交接。[单振荡服务受理](<service-shake.md>)已接入显式工厂、纯预检与原期限继续，[正式运行会话](<runtime-shake-service.md>)已接通 RACK 准备及 CLI/MCP。
- [添加检查](<add-inspection.md>)已接入空针筒门禁、来源跳过及前置清洗选择。[前置清洗定位](<clean-position.md>)复用共用运动核心，覆盖抬针、废液位平移和下针。[清洗预留与结算](<clean-position-transition.md>)提供完整单元及两实体候选，[定位日志提交](<position-effect-commit.md>)已接入清洗的私存重算与重放。[清洗纯进度](<clean-position-advance.md>)支持检查和已确认停止的零位移推进。[清洗新鲜查询](<clean-position-query.md>)补齐定位版本并刷新完整父依赖。[清洗发送链](<clean-position-executor.md>)已串联检查、定位及查询。[清洗取液阀候选](<clean-intake-valve.md>)在废液位准备独立阀参数及两实体替换，成功后进入取液泵阶段。[清洗阀提交](<clean-valve-commit.md>)已接入私存重算、重放与恢复。[清洗阀发送链](<clean-valve-executor.md>)已串联下针、取液阀及成功结算。[清洗取液泵候选](<clean-intake-pump.md>)按固定清洗量构造库存三实体替换，成功后保存等待截止时间。[清洗取液持久化](<clean-intake-pump-commit.md>)已接入私存重算、期限重放及恢复。[清洗取液发送链](<clean-intake-pump-executor.md>)已串联定位、切阀及取液。[清洗原期限等待](<clean-wait.md>)已接入到期判定和任务纯进度提交，成功进入排液阀阶段。[清洗排液阀](<clean-dispense-valve.md>)已接入阶段分派和原两实体发送流程，成功进入双泵阶段。[清洗双泵候选](<clean-parallel-pump.md>)构造同板 PAR、三实体预留和完整成功候选，固定结算 WATER 新增用量。[清洗双泵提交](<clean-parallel-pump-commit.md>)已接入原基值、三个原事实及完整重放。[清洗双泵发送](<clean-parallel-pump-executor.md>)已接入预留刷盘后的同板 PAR、三个原观测保存及三实体结算。[清洗末次抬针](<clean-lift-after.md>)已接入安全高度及清洗 done，保留两泵和来源依据。[清洗完成后推进父添加](<clean-parent-advance.md>)已通过单任务提交交接至 Source。[添加首次来源准备](<add-intake-preparation.md>)已提供网格药品来源、精确选量及 Source/lift 任务候选。[添加准备提交](<add-intake-commit.md>)已接入闭合生命周期事件、单任务同步发布及私存重算。[添加来源定位](<add-source-position.md>)已接入三阶段运动、来源新鲜查询及原发送流程。[添加取液阀](<add-intake-valve.md>)已接入原两实体提交和发送流程，成功后进入 Aspirate/pump。[添加来源取液泵](<add-intake-pump.md>)已接入精确库存三实体提交及发送流程，成功后进入 Aspirate/lift_after。[取液后安全抬针](<add-intake-lift.md>)已接入原定位提交和发送流程，成功后进入 Aspirate/done。[首次目标批次准备](<add-target-preparation.md>)已接入目标传输、预算预留及单任务提交，成功后进入 Target/lift。[目标管定位](<add-target-position.md>)已接入三阶段运动、新鲜查询和原发送流程，成功后进入 Target/valve。[目标排液阀](<add-dispense-valve.md>)已接入原两实体提交与发送流程，成功后进入 Dispense/pump。[目标排液泵](<add-dispense-pump.md>)已接入预算结算和精确排空，成功后进入 Dispense/lift_after。[排液后安全抬针](<add-dispense-lift.md>)已接入已用预算和空针筒门禁，成功后进入 Dispense/done。[首次批次收尾](<add-batch-finish.md>)已接入单任务生命周期提交，已送量不足总量时进入 Source，已送满时进入 PostClean。[后置清洗首次定位](<post-clean-position.md>)已接入独立后置配置、原定位及新鲜查询，成功后进入 PostClean/intake_valve。[后置取液阀](<post-clean-intake-valve.md>)已接入独立阀参数和原两实体流程，成功后进入 PostClean/aspirate。[后置取液与等待](<post-clean-intake-pump.md>)已接入独立后置量、三实体库存结算和原期限，等待到期进入 PostClean/dispense_valve。[后置排液阀](<post-clean-dispense-valve.md>)已接入已填充内容门禁及独立后置输出，成功进入 PostClean/parallel_dispense。[后置双泵](<post-clean-parallel-pump.md>)已接入独立后置参数、3 个原观测及 WATER 三实体结算，成功进入 PostClean/lift_after。
- [滴定首次检查](<titration-inspection.md>)已提供固定会话、初始预算、完整项目资源语义门禁及可信余液的来源/目标选择。候选保持空窗口、空段及零已用/预留；[原子启动与检查提交](<titration-inspection-commit.md>)接入单任务同步发布及完整重放，[首次来源准备](<titration-intake-preparation.md>)按容量、库存和行程准备传输并持久化。[来源定位](<titration-source-position.md>)已通过原预留、查询及结算至Valve；[来源取液阀](<titration-intake-valve.md>)已通过两实体预留、完整事实结算和重放进入Aspirate/Pump；[来源取液泵](<titration-intake-pump.md>)复用精确库存三实体预留及完整PMOVE结算进入LiftAfter。[取液后安全抬针](<titration-intake-lift.md>)已通过原定位链至Aspirate/Done。[首次目标准备](<titration-target-preparation.md>)已支持可信余液与完整取液双入口，以单任务提交保存零选量、零预算预留的Target/Lift。[目标定位及新鲜查询](<titration-target-position.md>)复用原运动、零推进和PrepareTarget锚点进入Target/Valve。[目标排液阀](<titration-dispense-valve.md>)复用原两实体阀链交接Vision/Done，保持零选量预算与空窗口。[视觉会话核心](<titration-vision-session.md>)已接入独占绑定、固定项目交付及有界就绪，保持空加液窗口。[可信就绪记录](<vision-ready-observation.md>)已提供专用写入、私有索引和完整重放。[首次机械就绪窗口](<vision-window-commit.md>)已通过真实会话复核、单任务同步发布、私存重算及恢复关闭窗口，预算和物理状态保持。[有限加液段候选](<titration-segment.md>)已提供窗口消费、单泵预留和完整成功计量；[专用持久化与派发](<titration-segment-commit.md>)已接入真实Worker、原事实重算、并发请求去重及连接发送门禁。[后续窗口与连续段](<next-vision-window.md>)已保存当前实体依据并沿原加载连接执行下一段，保持累计预算和历史；[补取纯准备](<titration-refill-preparation.md>)已复用请求与取液检查，按当前容量/库存/行程准备来源传输并保持累计预算；[补取登记与私存](<titration-refill-commit.md>)已保存未受理加液段记录，接入实时绑定、跨类别请求去重和重放；[补取来源机械链](<titration-refill-source.md>)已复用原定位、查询、阀泵和抬针，保留累计预算与同来源余液并精确结算新增库存量。[补取返回目标](<titration-refill-target.md>)已通过定位、查询和完整切阀发布机械就绪。[补取后窗口](<refill-vision-window.md>)已在原视觉连接上发布新剂量纪元并验证后续加液。[最终判断入口](<titration-final-review-start.md>)已在预算耗尽后保存末段确认进度及判断期限。[最终判断结算](<titration-final-review-resolution.md>)已处理完成、仍需加液和超时。[余液检查](<titration-residue.md>)按当前停止和内容证据进入收尾或暂停。[终点后安全抬针](<titration-endpoint-lift.md>)确认 Z0 和停止后清除目标传输。[默认滴定动作完成](<titration-completion.md>)同期保存父动作结果和液路记录。[机械传输驱动](<titration-transfer-driver.md>)串联原定位、查询、阀泵及抬针。[滴定启动驱动](<titration-start-driver.md>)从已受理任务完成检查、机械准备和首次视觉开窗。[有限加液驱动](<titration-dose-driver.md>)衔接后续开窗、按需补取和最终判断入口。[最终判断与收尾](<titration-finish-driver.md>)完成判断答复、超时、空针筒抬针和默认动作完成。[滴定运行驱动](<titration-run-driver.md>)已串联同一视觉绑定下的完整默认滴定。[单滴定任务受理](<service-titration.md>)已接通应用协调器。独立服务的视觉资源加载和模拟视觉接入继续推进。
- [滴加首次检查](<dropwise-inspection.md>)已固定整动作总脉冲和首份量，按可信同来源余液选择来源或目标准备，保留预算与份下标。[原子启动与检查提交](<dropwise-inspection-commit.md>)已接入单任务发布和私存重放重算。[来源补取准备](<dropwise-intake-preparation.md>)按整动作余量、分数内容和库存选取容量批次，保留份内进度；[来源准备提交](<dropwise-intake-commit.md>)已接入设备库存版本核对、同步发布和私存重放重算。[来源定位](<dropwise-source-position.md>)已接通抬针、平移、下针和初始/后续新鲜查询；取液阀泵及目标取排液继续接入。
- [完整添加驱动](<add-driver.md>)已串联检查、前后清洗及[多批次取排液](<add-multiple-batches.md>)。原期限等待和检查暂停保留，父完成支持后续动作交接。[独立添加装配](<runtime-add-service.md>)补齐 WATER 与双泵能力并接入正式 CLI/MCP。
- [添加启动与检查提交](<add-inspection-commit.md>)原子保存首次启动、阶段选择或暂停。私存及重放从当前任务与设备重算，预算及物理状态保持原值。
- [前置连续驱动](<pre-clean-driver.md>)完成固定全部循环及末次抬针，再经原父推进交给来源取液。[前置循环交接](<pre-clean-cycle.md>)复用共用现场检查，以单任务提交继续液路。
- [独立清洗初始定位](<standalone-clean-position.md>)使用独立父进度及 standalone_clean 配置，提供检查、抬针、废液位定位和下针候选。[预留与成功结算](<standalone-clean-position-transition.md>)已接入两实体提交、事实核对与完整重放。[定位执行器](<standalone-clean-position-executor.md>)已通过独立模拟 Pico 的纯推进、新鲜查询和派发。液路与服务装配继续推进。
- [独立清洗首次取液](<standalone-clean-intake-pump.md>)已接通独立父进度、精确库存三实体提交与原期限保存，实际模拟 Pico 从定位及切阀进入 Settle。[原期限等待](<standalone-clean-wait.md>)已接通，到期前零写入，到期后进入 DispenseValve。[首次排液阀](<standalone-clean-dispense-valve.md>)已接通独立输出与单层在途，完整成功进入 ParallelDispense。[首次双泵](<standalone-clean-parallel-pump.md>)已接通，确认空针筒并精确结算 WATER 库存后进入 LiftAfter。[循环交接](<standalone-clean-cycle.md>)已接通非末次零发送推进与后续完整液路，各次取液保存本次期限。[末次抬针](<standalone-clean-lift-after.md>)已接入 Z 回安全高度及已停止的零位移推进，成功进入未完成的 Done。[父动作收尾](<standalone-clean-completion.md>)以零发送两实体提交保存完整结果和液路完成动作，末动作成功或交接下一动作。[连续驱动](<standalone-clean-driver.md>)已装配全部液路循环、原期限等待和末次抬针，返回后由调用方收尾。[Accepted 启动](<standalone-clean-start.md>)以首次纯推进同时发布 Running、开始时间和 Lift。[单 Clean 服务受理](<service-clean.md>)已装配纯预检、原期限等待和父收尾；[正式运行时](<runtime-clean-service.md>)已接通 CLI/MCP。
- [清洗取液共用准备](<clean-intake-preparation.md>)已提取机械、精确计量和库存检查，前后置上下文继续负责所属父身份与循环，为独立清洗复用原取液实现。
- [独立清洗首次取液阀](<standalone-clean-intake-valve.md>)已接通独立配置、单层预留、原事实结算及实际模拟 Pico 派发，成功后进入 Aspirate，由独立取液泵承接。后续排液和循环继续推进。
- [清洗共用核心](<clean-driver-core.md>)统一阶段循环、期限等待及版本核对，前后置通过具体范围装配。
- [后置连续驱动](<post-clean-driver.md>)串联全部液路循环、原期限等待及末次抬针。等待到期后使用当前任务版本继续，Done 交给父动作收尾。
- [后置循环交接](<post-clean-cycle.md>)通过单任务生命周期提交准备后续液路。重复取液复核清洗液库存版本，循环期间保持废液深度。
- [后置末次抬针](<post-clean-lift-after.md>)在全部循环结束后回到安全高度及 PostClean/done，保留完整 WATER 和来源依据。零位移使用单任务纯进度。
- [添加目标排液驱动](<add-dispense-driver.md>)连续完成已准备目标批次的定位、查询、切阀、排液和安全抬针。结果返回未完成的父添加及末次位置关联。
- [添加来源取液驱动](<add-intake-driver.md>)连续完成来源定位至取液后抬针。结果交给目标准备，库存由原三实体流程结算。
- [取排液阶段共用核心](<dispense-driver-core.md>)统一阶段循环及版本增量核对，加水和添加通过具体范围装配。
- [父添加收尾](<add-completion.md>)承接零次后清洗和末次清洗 Done，原子提交任务、设备及动作结果。末动作结束任务，后续动作保持运行并交接下标。
- [等待决策](<../../src/domain/wait-decision.ts>)精确计算截止时间，后续沿用已保存的截止点。WaitAction 复用该规则生成候选决策。
- [UvAction](<../../src/application/actions/uv-action.ts>)量化固定用量，检查入口库存、预算和设备就绪。动作使用注入身份生成单段 PMOVE 候选，pump 阶段核对已刷盘终态后生成完成决策。
- [UV 预留](<../../src/application/tasks/uv-task-reserve.ts>)把任务启动、预算与库存预留装入三实体候选。UV 位置与停止状态保留旧候选，不提前确认运动。[UV 结算](<../../src/application/tasks/uv-task-settle.ts>)匹配原实例、代次、编号与完整成功量，精确结算后在内部计算 pump 与 done。
- [UV 执行器](<../../src/application/tasks/uv-task-executor.ts>)先提交预留，再派发原单元。登记与终态分别处理，保存事实后提交三实体结算。存储故障、未知提交结果或失配事实使实例阻塞。状态查询读取写入器的已发布值，运动期间保持可用。
- [加水定位执行器](<water-position-executor.md>)绑定任务版本和取排液子节点，预留刷盘后复核授权及通信代次，再派发 MXY/MZ。登记失败时仍尝试保存原终态，成功时提交两实体结算。通信失步及存储故障保留原预留并阻塞后续执行。
- [定位后的新鲜查询](<water-position-query.md>)绑定最近定位提交，查询平台或 Z 后原子更新设备和任务依赖。写入器及重放核对原终态和派生观测同值，查询保留阶段、预算及液路。独立模拟 Pico 已验证抬针、平台查询、平移、Z 查询和下针。
- [零位移推进](<water-position-advance.md>)只发布任务，缺少运动版本时仍可跳过已到位阶段。最近定位提交索引在同步成功后更新，查询从该索引核对任务和设备。独立模拟 Pico 已验证零位移抬针、零位移平移、Z 查询和下针。
- [加水取排液阀候选](<water-valve-transition.md>)从固定通用阀参数准备 VALVE 单元。预留将输出退为未知候选，成功后进入对应泵阶段。内部切换保留针筒内容及来源依据，预算与库存保持原值。[阀两实体提交](<valve-effect-commit.md>)负责私存重算、因果事实及重放。[阀执行器](<water-valve-executor.md>)在预留刷盘后派发命令，保存登记及原终态，再提交结算。独立模拟 Pico 已验证非零和零位移定位后切阀，完整编排见[完整加水驱动](<water-driver.md>)。
- [加水排液泵候选](<water-pump-transition.md>)在阀成功后构造 PMOVE SYRINGE 单元。成功终态确认本批预算并精确扣减余量，累计进度后进入抬针阶段。[泵两实体提交](<pump-effect-commit.md>)复核原预留及完整事实链，重放和恢复沿用同一私存匹配。[泵执行器](<water-pump-executor.md>)在预留刷盘后派发原命令，保存登记和终态，再提交结算。独立模拟 Pico 已衔接排液后的抬针，完整编排见[完整加水驱动](<water-driver.md>)。
- [加水目标管排液驱动](<water-dispense-driver.md>)从已准备批次的 target/lift 连续执行定位、查询、切阀、排液和抬针。驱动检查每步发布版本，失败后保留原码并停止。子阶段 done 时返回任务及末次安全抬针关联，供[完整加水驱动](<water-driver.md>)提交父完成。
- [加水余液批次与父完成候选](<water-lifecycle-transition.md>)按精确余量、剩余量和运动范围选择批次，仅预留预算。完整排液并抬针后，父完成候选建立加水完成依据并保留可信余液。[生命周期提交](<water-lifecycle-commit.md>)从私存重算准备和完成，核对原定位快照及实际完成事件 UUID。[取液准备候选](<water-intake-preparation.md>)按容量、库存和行程生成 source/lift 进度。[取液准备提交](<water-lifecycle-commit.md>)核对当前设备及库存版本，以私存重算选量后发布任务。[取液安全抬针](<water-intake-lift.md>)复用定位执行器，保留来源库存依赖后直接进入 valve。[取液阀切换](<water-intake-valve.md>)在安全高度切阀，保留来源库存依赖后进入 aspirate/pump。[针筒取液候选](<water-intake-pump.md>)构造任务、设备和库存的三实体预留，完整成功后扣库存并确认针筒内容。[取液三实体提交](<intake-pump-effect-commit.md>)保存私存基值并核对原事实链，刷盘后一起发布任务、设备和库存。重放及恢复保留未决库存占用。[取液执行器](<water-intake-pump-executor.md>)在三实体预留刷盘后派发针筒，核对原终态并提交库存结算。[完整加水驱动](<water-driver.md>)从空进度组织余液复用、按需取液、分批排液和父完成。[单加水服务受理](<service-water.md>)已接入纯前提检查及首次批次原子启动，[正式运行会话](<runtime-water-service.md>)已接入设备准备及显式液路声明。
- [本地任务转换](<../../src/application/tasks/local-task-transition.ts>)计算等待任务的开始、推进、暂停、恢复和取消。管理、进度与存储版本分别更新；存在预算预留时交统一结算流程。
- [串行任务提交](<../../src/application/tasks/local-task-runner.ts>)复制入队请求，按已发布状态判定转换。刷盘回执和存储代次均有效后发布替换值；存储故障或旧回执使协调器冻结。
- [服务应用](<../../src/application/service-application.ts>)统一规范内容去重与跨用途实验名额。受理刷盘并读回任务后，请求保存固定创建结果，后台继续执行。未知结果保留名额，查询显示进程内阻塞代码。
- [后台驱动](<../../src/application/service-task-drivers.ts>)通过固定表装配受支持的计划。[单添加受理](<service-add.md>)按清洗原期限继续原工厂实例。设备提交回到同一串行边界，计时和运动在边界外等待。只有已提交终态允许释放名额。
- [模拟快照工厂](<../../src/infrastructure/simulation/snapshot-fixture.ts>)生成默认、无参考和大目标管 3 个固定变体。工厂按 RFC 8785 编码并计算 SHA-256 摘要，再递归冻结对象与数组。
- [快照语义校验](<../../src/domain/simulation-snapshot-validation.ts>)汇总布局与资源错误。[布局与来源校验](<../../src/domain/simulation-snapshot-layout.ts>)使用整数微逻辑单位合成网格位置。[资源校验](<../../src/domain/simulation-snapshot-resources.ts>)检查拓扑、针筒容量和固定动作参数。
- [模拟库存初始值](<../../src/infrastructure/simulation/inventory-fixture.ts>)为 4 个固定来源构造带证据的独立实体。装配层负责首次提交库存。
- [首次日志初始化](<initial-publication.md>)校验模拟草稿，提交设备与库存，再准备初始基线和代次。入口经真实不覆盖发布并重读验证后，才返回初始化回执。
- [日志写入器](<../../src/infrastructure/persistence/journal-writer.ts>)让事实、业务提交与隔离记录共用队列、序号、哈希链和存储代次。[维护记录](<tail-isolation.md#维护记录与恢复门禁>)按证据 ID 保存幂等回执，恢复提交等待全部隔离记录刷盘。文件依赖仅需追加与同步，可绑定真实追加会话。[业务状态](<../../src/infrastructure/persistence/business-commit-state.ts>)检查提交内容、结算键、全部版本和真实事实关联。同步成功后一次发布实体与索引，失败保留旧值。模拟业务模式接收显式新初始化或经验证的恢复源。[恢复装配](<runtime-recovery.md>)已协调换代、维护记录和完整状态恢复提交。[独立模拟 UV 服务](<runtime-uv-service.md>)已接入恢复后的设备状态准备。
- [任务日志查询](<task-log-query.md>)已接入有界文件读取、签名游标、应用和 HTTP，由正式恢复宿主装配。CLI 的 task logs 与 MCP 的 logs 详情读取同一分页接口。
- [模拟日志装配](<../../src/infrastructure/persistence/simulation-journal-codec.ts>)组合当前设备事实、任务和模拟业务 Schema。影响提交按 operation 分支编译并校验完整输入。事实同步成功后才登记索引；[定位结算](<position-effect-commit.md>)核对预留、意图、登记及观测的身份和日志顺序。
- [新鲜设备状态提交](<device-state-commit.md>)从本次查询及管理终态重算设备替换。意图、登记与观测均刷盘后才接受提交。同步成功后发布状态，重放复用同一匹配。[模拟能力查询](<simulated-capabilities.md>)提供固定 CAPS 页。[无活动 HALT](<idle-halt.md>)提供原始停止事实，[三泵确认](<pump-stop-commit.md>)建立显式停止依据。[三泵状态与能力](<pump-state-commit.md>)更新对应资源，[平台与三轴投影](<platform-state-commit.md>)保存汇总、明细及未知候选。[管理阀输出](<valve-state-commit.md>)更新液路输出依据，[管理针筒结果](<syringe-state-commit.md>)保存运动状态与内容失效。[管理 XY/Z 结果](<platform-motion-commit.md>)更新位置及停止依据，保留未报告版本的未知性。终态使用具体投影类与静态表。
- [设备日志装配](<../../src/infrastructure/persistence/device-journal-codec.ts>)校验发送意图、登记与设备观测。[设备事实策略](<../../src/infrastructure/device/journal-device-policy.ts>)使用真实日志回执控制发送许可。观测刷盘后返回 SavedActionFact，日志事件身份与证据身份分别保存。故障证据缓冲最多 128 项、总量最多 1 MiB。
- [候选文件协调](<../../src/infrastructure/persistence/candidate-file.ts>)完成同步、分块重读、哈希和发布后核对。不确定结果保留证据并冻结引用；真实 AtomicFilePort 适配尚待接入。
- [设备参数装配](<../../src/infrastructure/device/parallel-command.ts>)覆盖普通操作和获准 PAR 组合。[结果解析](<../../src/infrastructure/device/native-result.ts>)接入回零、运动与阀终态。[PAR 解析](<../../src/infrastructure/device/parallel-results.ts>)分别保存组与成员证据。未知计数与矛盾反馈按原值保留。
- [管理结果解析](<../../src/infrastructure/device/management-results.ts>)接入许可、参考、使能与板查询结果。PROBE 分开保存 5 个计数，B1 缺失通道保持未知。
- [能力结果解析](<../../src/infrastructure/device/capability-results.ts>)读取 CAPS 全部 16 个字段，保留独立能力位与验证标记。[UV 能力投影](<simulated-capabilities.md>)已检查请求页、页链与边界。完整分页收集和独立设备准入仍待装配。
- [状态结果解析](<../../src/infrastructure/device/state-results.ts>)按原请求资源解析 SYSTEM、PLATFORM 和单资源结果。完整命令入口传入资源上下文，操作名入口保持已有行为。
- [SYNC 结果校验](<../../src/infrastructure/device/sync-result.ts>)核对本次 challenge 与完整同步字段。SYSTEM 快照仍由状态查询建立。
- [唯一发送器](<../../src/infrastructure/device/at1-device-port.ts>)在发送意图刷盘后重查许可与存储代次。登记确认推进连续编号，终态独立分派。[ticket 状态](<../../src/infrastructure/device/device-ticket-state.ts>)分别结算登记与终态。受限 PING 可越过未完成的旧刷盘等待。[无活动 HALT 结果](<idle-halt.md>)已接入，正目标停止与完整 RESULT 查询仍待接入。
- [模拟 Pico](<../../src/infrastructure/simulation/simulated-pico.ts>)处理 AT1 帧、有限泵运动与[阀输出](<simulated-valve.md>)。[针筒运动](<simulated-syringe.md>)已检查当前阀版本与独立行程。[Z 有限运动](<simulated-z.md>)保存独立参考、位置、计数及成功或 UNKNOWN 事实。[RACK 有限运动](<simulated-rack.md>)已接通独立参考、查询与往返，成功和 UNKNOWN 原始事实已通过真实文件重读。[RACK 业务投影](<rack-state-commit.md>)将查询、能力和管理运动发布到设备，保持平台及液路并保留未知影响。[XY 定位](<simulated-xy.md>)核对平台版本和 Z 安全高度，保存两轴计量与平台查询。[同板双泵 PAR](<simulated-pump-parallel.md>)保存两个成员及组终态。[独立 Worker](<../../src/infrastructure/simulation/simulated-pico-worker.ts>)以有界字节队列和定时器运行。[字节传输](<../../src/infrastructure/simulation/simulated-byte-transport.ts>)复制输入并核对写入回执。运动要求显式参考与 ARM，运动结果采用 SW/COMMAND 软件依据。无活动 HALT 在两板模拟确认后返回 BOARD 停止依据，RECOVER 显式返回 UNARMED。
- [运行目录持有](<../../src/infrastructure/platform/runtime-ownership.ts>)使用本机 NTFS 身份与独占句柄。内部 locks 和锁文件拒绝重解析点，运行目录本身支持别名。活跃或失效的文件会话阻止目录释放。目录开始释放后，原凭据只可重试释放。
- [运行路径校验](<../../src/infrastructure/platform/runtime-path.ts>)先校验原始路径段，再统一分隔符。路径保留大小写和 Unicode 文本。
- [Win32 只读文件原语](<../../src/infrastructure/platform/win32-file-read.ts>)提供 nofollow 打开、属性与有界偏移读取。
- [父句柄相对打开](<../../src/infrastructure/platform/nt-relative-file.ts>)逐段打开并登记子句柄，再检查属性。[NT 绑定](<../../src/infrastructure/platform/nt-relative-native.ts>)使用稳定原生内存。未决调用使适配器失效，现场保留至进程退出。
- [相对发布原语](<../../src/infrastructure/platform/nt-publication-file.ts>)提供不覆盖改名、硬链接与 POSIX 替换。[发布 NT 绑定](<../../src/infrastructure/platform/nt-publication-native.ts>)使用独立 ULONG Flags=3 结构。旧目标以只读句柄允许 DELETE 共享，替换期间继续持有。未决或异常调用保留全部借入句柄与参数。原语不比较旧 FileID，完整替换仍待接入。[真实 Worker 首次发布](<first-publication.md>)已提供不覆盖入口。
- [文件会话后端](<../../src/infrastructure/platform/read-session-backend.ts>)核对根身份，再逐段打开文件并保留父链。[受控目录准备](<directory-preparation.md>)通过 FILE_OPEN_IF 创建或打开最后一级目录，关闭临时父链后返回。文件凭据保存写权限。普通缺失文件允许继续调用。关闭顺序为文件、父链、根目录。
- [Win32 写入原语](<../../src/infrastructure/platform/win32-file-write.ts>)先核对追加偏移，再循环写入并显式同步。偏移拒绝允许继续调用；写入结果不确定或同步失败使会话失效。
- [文件 Worker 客户端](<../../src/infrastructure/platform/runtime-read-session.ts>)共用只读与追加会话队列。写入字节入队时复制并计算哈希，文件句柄按原对象关联。[Worker 入口](<../../src/infrastructure/platform/read-session-worker.ts>)同步调用后端。排空回执与正常退出均确认后，客户端解除会话登记。失效会话保留 Worker 和目录凭据。
- [用途凭据](<../../src/service/credentials.ts>)和[请求登记](<../../src/service/request-admission.ts>)处理轮换、撤销、同键查重与冲突。
- [发现生命周期](<discovery-publication.md>)私存实例内容，经同一源句柄核对后发布或撤销。[旧发现退役](<stale-discovery-retirement.md>)在新持有者验证身份后保留旧字节，再允许新实例发布。内容变化时保留入口，结果不明时停止启动。
- [发现读取](<../../src/infrastructure/client/discovery.ts>)和[认证客户端](<../../src/infrastructure/client/http-client.ts>)核对目录与实例身份，并为响应体保留总截止时间。写请求失败后不自动重投。
- [HTTP 工厂](<../../src/service/m1-http-service.ts>)监听 127.0.0.1，接入 6 个认证路由。用途门禁先于请求体校验，路由委托同一服务应用。服务查询按当前主体投影能力。
- [本地客户端](<../../src/infrastructure/client/local-service-client.ts>)只读查询 Win32 目录身份，在内部读取 management 凭据。[CLI](<../../src/cli.ts>)提供初始化、恢复服务启动、服务状态、计划预览、提交、任务状态、任务日志及请求状态命令。

## HTTP 与 CLI 装配

HTTP 工厂接收应用和当前凭据权限对象。[CLI 初始化](<runtime-initialization.md>)生成配置、数据、凭据和首次日志入口。[恢复后的服务](<wait-service-run.md>)已接入目录持有、日志恢复、认证应用、发现发布与终端退出。无恢复阻塞时，[模拟 UV 装配](<runtime-uv-service.md>)准备当前设备并开放单 UV。存在旧未结束任务或设备未决影响时，实例保留等待分支。[显式只读 API](<read-only-service-run.md>)保留诊断用途。

CLI 的 init 在无服务连接时初始化目录，结果采用 RuntimeInitializationResult。查询与任务命令连接已发布发现信息的服务，结果采用 ClientResult JSON。所有命令显式提供运行目录，任务提交提供原服务实例。提交默认为模拟模式。

```powershell
node dist/shared-service/src/cli.js init --runtime "<运行目录>"
node dist/shared-service/src/cli.js --runtime "<运行目录>" service status
node dist/shared-service/src/cli.js --runtime "<运行目录>" task preview --plan "<计划文件>"
node dist/shared-service/src/cli.js --runtime "<运行目录>" task submit --plan "<计划文件>" --confirm --service-instance-id "<原实例UUID>" --request-id "<请求UUID>"
node dist/shared-service/src/cli.js --runtime "<运行目录>" task status --task-id "<任务UUID>"
node dist/shared-service/src/cli.js --runtime "<运行目录>" task logs --task-id "<任务UUID>" --limit 50
node dist/shared-service/src/cli.js --runtime "<运行目录>" request status --purpose management --request-id "<请求UUID>"
```

省略 request-id 时，CLI 在首次发送前生成一次。创建请求的 succeeded 只表示受理已刷盘；执行结论通过 task status 查询。

## 验证与后续接入

类型检查、枚举与依赖边界检查、构建均通过。公共 Schema 已生成并验证 127 项。四项审阅改动的集中验证和定向复验覆盖 84 个文件、1423 项测试，失败项均已通过复验。UV 执行器夹具每 500 ms 发送真实 PING，运动开始后排空保活，再核对最终结算日志。

快照布局与资源校验分别包含 27 项和 25 项测试。组合入口另有 10 项测试，检查结构、哈希和语义的执行顺序。未配对 Unicode 代理项和超过 1 MiB 的规范编码均返回 INVALID_HASH。重新计算哈希后的悬空引用仍被拒绝。

计划分析公共模型包含 20 项测试。静态分析与等待受理构造分别包含 41 项和 35 项测试。初始预算另有 9 项测试，检查请求量、身份、标定和副本隔离。原始等待计划到日志的 4 项调用测试检查候选零写入、刷盘后可见和多等待执行。同一候选重试、内容冲突与同步失败分别核对结果。

项目与资源公共模型包含 27 项测试，已完成独立复核。纯资源门禁包含 26 项测试，输入与组合入口分别包含 8 项和 9 项测试。验证覆盖精确版本、所属标签、浓度依据与副本隔离。项目重算哈希后，悬空标签和失效批次声明仍被拒绝。门禁与组合入口已完成独立主路径复核。

完整资源候选的 3 项功能测试通过，覆盖混合 9 类动作与资源预算。非液体空预算和失效项目版本分别验证。既有等待候选的 3 项主路径回归通过。候选与预算类型已完成独立主路径复核。

原业务写入器的 25 项测试回归通过。等待任务到真实 JournalWriter 的调用另有 3 项测试，逐行验证受理、开始、等待、暂停、恢复和完成。延迟同步期间查询保持旧值，完整 LF 行同步失败仍保留不确定结果。

统一业务写入器的 3 项功能测试通过。初始化、受理、预留、保存事实和结算共用同一日志链。验证覆盖三实体版本、提交与结算幂等、原事实关联及同步发布门禁。上述写入器测试使用内存文件注入。

[只读日志重放](<journal-replay.md>)重建当前业务与事实索引。[有界段读取](<journal-reader.md>)直接验证文件字节并报告活动段尾片段。[发布入口装配](<journal-publication.md>)核对 manifest、代次描述和初始空基线，再读取连续段。[尾隔离证据验证](<journal-publication.md#尾隔离证据>)已关联替代段、原文件和独立尾证据。[候选准备](<tail-isolation.md>)已接入单次来源认领、分块复制、同步与重读。[发布候选](<tail-isolation.md#新代次与发布候选>)已生成新活动段和代次引用。[维护记录](<tail-isolation.md#维护记录与恢复门禁>)已接入证据回执、恢复门禁与因果顺序。维护记录与恢复主路径共 4 个文件、57 项测试通过，包含真实 Worker 的 500 步 UV 重建。

[恢复候选](<recovery-state.md>)已接入任务中断、旧物理依据失效及预留保留。[恢复提交](<recovery-commit.md>)验证完整候选和紧邻前驱，刷盘后发布并支持重放。[状态交接](<recovery-handoff.md>)已保留完整索引，并接入恢复前写入门禁。维护状态与业务状态一起交接。完整发布端口、非零基线装载和目录恢复启动仍待接入。

SYNC 校验的 1 项功能测试通过。真实模拟 Worker 的 3 项通信测试通过：

- UV 有限运动期间可查询，终态与资源查询均返回 500 步。
- 发送意图刷盘前零字节写入。
- 受限 PING 越过旧刷盘等待，使用未消耗的编号继续。

上述通信测试使用注入策略回执。真实日志与设备发送另有 2 项集成测试通过。测试使用文件 Worker 刷盘，并逐行校验完整日志链。发送时的最后刷盘事件与原发送意图一致。保存观测的 event_id 可在真实日志中查到。完整 LF 追加后注入同步失败时，普通请求保持未提交。存储代次升至 2，受限 PING 使用编号 1 继续。A0 与 A5 独立主路径复核无必须修改项。

UvAction 的 2 项纯动作测试通过。另有 2 项预留与结算功能测试通过，验证 500 步、8750 nL 预留、库存精确扣减及输入隔离。未 ARM、错绑定或非终态事实均不能生成成功候选。

[UV 任务集成测试](<../../tests/device/uv-task-executor.windows.test.ts>)的 2 项功能通过。真实文件 Worker 保存初始化、受理和三实体预留，独立模拟 Pico 完成 500 步。运动期间 PING 和实体查询保持可用。保存终态后，同一次结算发布任务成功、预算转已用、库存扣减与软件位置更新。日志逐行验链。

结算完整 LF 行追加后注入同步失败时，三实体仍保持预留状态。存储代次升至 2，成功终态保持最后已刷盘记录，执行器阻塞后续执行。A0 与 A5 已复核主路径，必须修改项已修正。

[原应用准入测试](<../../tests/application/service-application.test.ts>)的 3 项测试通过。相同规范请求只创建一次，后台未确认结果时仍保留实验名额。等待计时期间可查询，跨用途共用名额，已提交终态后允许创建下一任务。创建请求的原结果保持不变。[单加水受理测试](<../../tests/application/service-water.test.ts>)的 8 项测试通过，覆盖显式工厂、受理前提、首次原子启动、完整重放和故障名额保留。

[HTTP 与 CLI 测试](<../../tests/service/http-cli.windows.test.ts>)的 2 项真实功能通过。独立 CLI 进程读取实际凭据与发现信息，通过认证 HTTP 调用服务。预览保持业务日志不变，单次 PMOVE 完成 500 步。运动期间可查询，最终预算与库存精确结算。认证、原实例、同请求去重和跨用途名额均通过门禁验证。

[调用夹具](<../../tests/fixtures/http-cli-runtime.ts>)使用真实文件 Worker 和独立模拟 Pico。库存使用本次初始化声明，每 500 ms 保存真实 PING 登记与观测。测试逐行验证日志链，关闭时排空心跳、设备与文件会话后释放目录。证据属于软件模拟设备，hardware_verified 保持 false。

CAPS 与 STATE 解析分别包含 44 项和 50 项测试。目录持有包含 6 项真实 Windows/NTFS 测试。只读文件另有 9 项原生测试。大小写敏感目录、junction 与文件符号链接回归均实际运行。

父句柄相对打开包含 45 项注入测试和 11 项真实 Windows 测试。父目录改名并创建旧名替身后，旧句柄仍读取原对象。祖先改名在本机返回 EPERM，只计入保护分支。真实 STATUS_PENDING、ACL 拒绝及分配或释放故障尚未覆盖；隔离与错误行为使用注入验证。

原生写入的 2 项真实功能测试通过，覆盖创建、追加、同步和偏移拒绝。追加 Worker 的 2 项功能测试通过，验证排队输入副本与既有文件追加。只读 Worker 的 2 项主路径回归通过。Worker 客户端已完成独立主路径复核。测试使用构建后的 Node ESM 入口。

不覆盖改名与硬链接的 2 项真实功能测试通过。Unicode 改名后重开字节一致，入口冲突时保留原字节。

POSIX 替换另有 2 项真实功能测试通过。旧目标允许 DELETE 共享时，原句柄与备份继续读取旧字节，新入口读取新字节，候选名称消失。缺失目标只验证预先打开拒绝。x64 ABI 实测符合规格。旧目标拒绝 DELETE 共享时，本机返回共享冲突。验证使用独占测试目录，不证明目标名称始终绑定旧对象。完整替换与断电安全尚未验证。

原生验证使用 Windows 10 专业版 10.0.19045 x64。Node.js 为 24.19.0，Koffi 为 2.16.3，文件系统为 NTFS。宿主为 DSH 后台 PowerShell，测试由 Vitest 执行。

检查命令为 `npm run typecheck`、`npm run lint`、`npm test` 和 `npm run generate`。生成命令先构建 Node ESM，再生成并校验公共 Schema。`npm run build` 生成 JavaScript、类型声明和源映射。

当前正式服务已接入等待、单 UV、[单加水](<runtime-water-service.md>)、[单添加](<runtime-add-service.md>)、[单振荡](<runtime-shake-service.md>)、[单独立清洗](<runtime-clean-service.md>)、[单滴加](<runtime-dropwise-service.md>)及[单Start](<service-start.md>)的 HTTP/CLI/MCP 调用。添加支持[多批次](<add-multiple-batches.md>)与[前置多循环](<pre-clean-cycle.md>)。等待与单 UV 已通过人工代码审阅，[MCP 正式服务集成](<../../../dsh/docs/impl/mcp-runtime-acceptance.md>)已核对这8类动作、客户端退出及服务重启。任务级完整Start、滴定、混合计划、模拟视觉、模型目录发现和项目仓库继续接入。[连续发布链读取](<publication-chain.md>)、[下一记录候选](<tail-isolation.md#新代次与发布候选>)和[统一发布协调器](<complete-publication.md>)已接入正常换代与尾隔离恢复。M1-G2 的停止与恢复收尾、真实字节传输及包验收尚未完成。阶段验收见[M1-G1 结果](<../../../docs/impl/m1-g1-acceptance.md>)，跨组件状态见[集成状态](<../../../docs/impl/README.md>)。
