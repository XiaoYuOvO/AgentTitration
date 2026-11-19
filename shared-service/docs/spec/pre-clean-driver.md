# 添加前置清洗连续驱动

## 范围与入口

PreCleanDriver 按固定配置串联全部前置清洗循环。从 PreClean/Inspect 完成原定位、阀泵、期限等待和末次抬针，返回 PreClean/Done。原[父添加推进](<clean-parent-advance.md>)单独交接至 Source，再交给[来源取液驱动](<add-intake-driver.md>)。

前置次数和[循环交接](<pre-clean-cycle.md>)匹配固定配置，初始下标为 0。非末次保持废液深度，最后一次按[末次抬针](<clean-lift-after.md>)返回安全高度。后置循环继续由原后置范围处理。

## 固定上下文与装配

PreCleanDriverContext 使用 PreCleanContext 复核固定定义及当前实体。完整 CleanStage 读取器表固定选择定位、一般清洗阶段及 Done 入口。位置阶段复用 CleanPositionContext。Done 必须得到原父推进的 Advance 决策，保证安全高度、空针筒、两泵及来源依据有效。

首次调用接受 Inspect 或 Settle。等待到期从原 Settle 继续。手动边界暂停后，同一实例从 Aspirate、ParallelDispense 或 LiftAfter 继续。每次读回复核当前任务版本、固定动作和清洗子节点，父进度与预算遵守原提交规则。

前置范围按[共用核心](<clean-driver-core.md>)固定装配原 CleanPositionExecutor、CleanPositionQueryExecutor、CleanValveExecutor、CleanIntakePumpExecutor、CleanWaitExecutor 和 CleanParallelPumpExecutor。两个阀阶段复用同一前置阀执行器。LiftAfter 在非末次提交循环交接，末次使用原定位执行器。

原执行器继续复核所在阶段的库存、阀输出、泵参数及完整依赖。原清洗单元、事实及持久化草稿保持原值。

## 等待与完成

未到 deadline_at 时返回 Waiting。提前调用保持原期限、任务、设备及库存，发送次数及日志新增数均为 0。到期后用当前任务版本继续，支持原实例或从持久化 Settle 建立的新实例。

Done 返回 Succeeded、当前任务及末次位置关联。父添加仍为 PreClean，已送量、预算及动作下标保持原值。调用方通过原 CleanPositionExecutor.advance 提交 Source，交接不发送设备命令。

授权、代次、版本及阻塞行为遵守共用核心。UNKNOWN 或未刷盘结算保留原预留，阻止末次抬针和后续取液。

## 代码与验收

驱动、范围及上下文放在 application/tasks/pre-clean-driver*.ts。执行契约按前置名称导出共用契约。

独立 Worker 主流程分别采用共用来源和独立来源。清洗完成后，经原父推进和首次取液准备进入 AddIntakeDriver，核对实际来源取液与安全抬针。完整重放核对任务、设备及全部库存。

主流程核对原期限和提前调用。清洗期间实验预算保持原值；清洗液与 WATER 用量由原库存结算。验证 Settle 新实例继续及零重复执行。

关键拒绝覆盖任务版本、节点身份及配置次数失配。同步门禁核对忙碌与请求隔离。取液或双泵结算失败、末次抬针预留失败和 UNKNOWN 须阻断后续发送。等待前后存储或通信代次变化须阻塞。

验证命令遵守共用核心。回归后置驱动、原前置发送链、末次抬针、父推进及来源取液。关键验证最多 3 轮，方案与代码分别提交。
