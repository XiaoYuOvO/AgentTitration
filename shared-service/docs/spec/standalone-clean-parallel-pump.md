# 独立清洗双泵

## 范围与前提

[排液阀](<standalone-clean-dispense-valve.md>)完整成功后，本入口发送同板 PAR，成员依次为 PMOVE SYRINGE 与 PMOVE WATER。完整成功后确认空针筒、结算 WATER 本次库存并进入 LiftAfter。支持固定次数的各次合法独立清洗循环，[循环交接](<standalone-clean-cycle.md>)承接非末次 LiftAfter；抬针、父完成及服务受理按依赖接入。

StandaloneCleanParallelContext 适配 StandaloneCleanContext，父进度同时提供共用清洗字段，限定当前合法循环的 ParallelDispense 及空期限。CleanParallelContext 增加保留具体父上下文类型的泛型和 createStandalone 入口，原前后置入口及默认类型保持 Add。

共用准备核对固定清洗液和 WATER 来源及实时库存，要求已知、批次匹配且无未决影响。清洗液库存版本须等于取液结算捕获值。阀输出须为 standalone_clean.dispense_us，XYZ 仍位于独立废液位及下针深度。设备同步、许可、两泵参考位置及停止依据、资源版本、能力和 PAR_SYRINGE_WATER 沿用原双泵门禁。

命令使用 standalone_clean.syringe_dispense 与 water_dispense，针筒排液须与 aspirate 等量反向，WATER 固定位移为正。内容按独立取液脉冲及针筒标定核对来源、批次和精确名义量。共用参数检查按各资源方向转换协议位移，并校验速度、行程和期限。

## 单层在途与三实体提交

CleanParallelUnit 增加默认 Add 的进度泛型；共用事实检查和三实体装配接受合法 Add 或 Clean 进度。StandaloneCleanParallelReservation 复用 CleanParallelContext.createStandalone、原成员影响、资源预留、事实检查与成功投影。

预留仅增加 WATER 本次名义量的库存占用，保留其他占用。针筒取液已扣除的清洗液保持原值。父进度保持 ParallelDispense，直接维护单层 pending_unit_id 与 inflight_unit；next_progress 为 LiftAfter，节点下标加 1。两泵及针筒内容退为未知候选。

完整成功要求 2 个独立成员与 1 个组终态，3 个不同原事件同属原操作、实例、通信代次及 Pico 编号，组内结果与独立成员同值。计数和资源版本沿用原完整成功规则。成功投影两泵位置及停止依据，确认已知空针筒并清空内容来源；液路原 last_source、last_completed_action 和失效记录保持原值。

WATER 库存精确扣减并释放本次占用。清洗液与 WATER 来源独立时清洗库存保持原值；来源相同时合并依赖，针筒液量不重复扣减。刷新两泵及来源库存依赖，预算和循环保持原值。

## 执行、私存与重放

双泵工厂增加完整 ActionType 表及独立处理器，Add 沿用完整 AddStage 表。共用执行器请求增加默认 Add 的动作泛型，预留类型接受前后置或独立对象，准备错误分类改为受保护方法。StandaloneCleanParallelPumpExecutor 绑定 Clean、核对版本动作及父节点并选择专用预留；独立身份错误和共用内容错误普通拒绝，实例可继续。

预留刷盘成功且当前三实体、授权和通信代次匹配后发送单条 PAR。保存意图、登记和 3 个原观测。普通暂停与取消复用[服务的整组边界](<service-clean.md#后台执行与完成>)。控制与结算在同一串行边界读取当前任务，设备与库存仍须等于原预留结果。私存和重放通过同一工厂分别从当前实体或原 parallel_before 基值重建候选，沿用 clean_parallel_pump 日志格式。

同步前保留已发布实体。同步失败、缺成员和 UNKNOWN 保留原预留与 WATER 占用。正式恢复中断任务，保留单层在途及 WATER 未决影响，拒绝旧成功结算。来源独立时清洗液库存保持原值。

## 验证

初始化前固定独立参数并准备 WATER 参考，实际串联定位、取液、原期限等待、排液阀和单条 PAR。独立针筒取液 40000 脉冲，排液 -40000 脉冲、速度 1431；WATER 排液 9000 脉冲、速度 1543。验证 3 个原观测、已知空针筒、共享及独立来源、精确库存扣减与保留其他分数占用，以及完整重放。

主要路径覆盖错误阶段或身份、独立父状态和内容失配普通拒绝后续用；预留同步前零发送、结算同步前不发布；私存及合法哈希重放拒绝两阶段进度、来源或库存篡改。故障覆盖同步失败、缺成员、UNKNOWN，以及恢复后旧结算拒绝。

执行类型检查、构建及 Schema 生成和 lint，回归前后置双泵候选、持久化与实际发送，以及独立排液阀。关键测试按文件执行，本功能从第 1 轮计数，最多 3 轮。遵守[项目约定](<../../../AGENTS.md#功能交付与验证>)，方案先单独提交再编码。
