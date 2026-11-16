# 滴加目标连续排液与等待续接

## 范围与接口

DropwiseDispenseDriver串联已准备目标传输的定位、查询、切阀、期限检查、实际排液和安全抬针。首次入口为Dropwise/Target且传输Lift，完成返回Dispense/Done及末次抬针关联，父动作保持未完成，由调用方提交[批次收尾](<dropwise-batch-commit.md>)。

请求按ActionType.Dropwise绑定当前任务版本、动作身份、动作下标和目标传输节点。构造依赖沿用WaterDispenseExecutorOptions。结果采用独立DropwiseDispenseExecutionStatus，包含Succeeded、Waiting、Rejected、Blocked，避免扩大原加水和添加结果类型。

错误使用闭合DropwiseDispenseExecutionCode：DriverBusy、DriverBlocked、InvalidState、StateChanged、ExecutionFailed、StorageUnavailable、StorageEpochChanged、CommunicationGenerationChanged；沿用对应小写snake_case值。失败联合保留原取排液执行器代码。Succeeded保存当前任务和position_anchor；Waiting保存当前任务、原deadline_at和整数remaining_ms。

## 受控读取与固定阶段

DropwiseDispenseContext实现原DispenseContext，捕获固定任务定义、原目标上下文和now_ms。每次读回检查当前任务、设备及原请求身份，固定分份、预算、选量、来源、标定、液路和设备前提由原滴加上下文核对。

完整TransferStage读取器固定装配以下入口：

| 子阶段 | 捕获入口 |
|---|---|
| Lift、Move、Lower、Valve | DropwiseTargetContext.create |
| Pump | DropwiseTargetContext.createDispense |
| LiftAfter、Done | DropwiseTargetContext.createDispenseLift |

位置决策复用DropwiseTargetPositionContext及DropwiseDispenseLiftContext。查询资格复用DropwiseTargetPositionQueryContext，原位置错误表示资格不成立。Done通过DropwiseBatchContext.create再核对已结算计量、预算、可信余液、安全高度和完整依赖，返回当前已提交任务，不发布收尾。

初始捕获接受Target/Lift或无在途的Dispense/Pump，版本须匹配请求。Pump入口允许同一实例等待续接，也允许新实例接管当前已持久化等待点；任务仍须Running且无暂停、取消及在途。结构错误转换为驱动InvalidState，初始普通拒绝，运行期间阻塞。

## 等待与会话

采用独立驱动及完整静态阶段表，定位、查询、阀、泵和抬针沿用[共用阶段处理器](<dispense-driver-core.md>)及原滴加执行器。只有Pump装配专用期限处理器，在原泵处理器前调用[inspectInterval](<dropwise-next-portion.md#只读等待与强制门控>)。等待规则留在滴加驱动，原共用核心及结果类型保持原值。

Waiting时读取当前已发布任务，核对任务及设备版本均未增加，返回原期限和剩余时间，不新增日志、泵预留或命令。到期前再次调用仍返回Waiting；恰好到期或已过期才调用原排液泵，并继续安全抬针。取液、定位及排队耗时沿原期限抵扣，不重计时。

同一实例跨等待保留固定定义、原任务及动作/传输身份、storage_epoch和communication_generation。调用方以当前任务版本继续；身份失配普通拒绝且保留原会话。每个阶段及读回前核对普通存储授权、存储代次和通信代次，跨代次使实例阻塞。新实例仍使用原上下文及泵工厂验证当前前提，正式恢复的Interrupted任务不能放行。

请求和快照引用在捕获时复制。单实例忙碌调用拒绝，成功或等待后解除忙碌。驱动状态保存当前子阶段、阻塞代码及等待期限。运行期间首个失败保留原代码，UNKNOWN或同步失败保留原执行器已发布预留并停止后续步骤。

## 发布与计量

每次原处理器成功后读回固定任务及当前设备，核对任务version、task_version及设备版本的原增量。阀和泵清空位置关联，运动、零位移推进或查询刷新后替换关联。Done要求末次抬针关联存在。

实际泵仍在原工厂强制检查Ready，预留刷盘后发送，成功事实结算同时增加份内与累计已送量并扣减预算占用。来源库存保持，精确余液可覆盖后续份或不足一个脉冲。部分份清旧期限、非最终满份保存新期限、最终份为null，已确认抬针沿原泵后规则检查。

## 文件与验收

目标连续排液实现位于[执行契约](<../../src/application/tasks/dropwise-dispense-execution.ts>)、[受控上下文](<../../src/application/tasks/dropwise-dispense-context.ts>)、[阶段处理器](<../../src/application/tasks/dropwise-dispense-driver-stages.ts>)和[驱动](<../../src/application/tasks/dropwise-dispense-driver.ts>)。原共用核心、协议Schema及持久化格式保持原值，不新增日志事件或定位锚点。完整串联见[完整滴加驱动](<dropwise-driver.md>)，正式服务装配见[单滴加运行装配](<runtime-dropwise-service.md>)。

独立模拟Pico验证直接余液及实际来源补取后的目标连续排液，核对两层计量、预算、余液、来源库存、安全高度、末次关联、继续收尾及完整重放。真实下一份链核对deadline前1ms已定位切阀后Waiting、重复早到零日志零发送、同实例恰好到期成功、新实例接管等待点和完整补取耗时抵扣。

关键故障覆盖初始版本/身份/预算拒绝、同步前旧值与忙碌隔离、泵预留或成功结算同步失败、UNKNOWN保留、等待跨存储/通信代次阻塞及正式恢复拒旧。保留原滴加定位、泵、抬针、来源连续驱动及原加水/添加连续排液回归。

先单独提交方案后编码。运行npm run typecheck、npm run generate及npm run lint；Vitest按文件使用node --max-old-space-size=8192 node_modules/vitest/vitest.mjs run <file> --pool=forks --maxWorkers=1 --execArgv=--max-old-space-size=8192。长流程夹具每500ms发送PING，精确零日志断言前暂停并等待在途心跳，关闭时清理计时器。关键验证最多3轮，保留用户文件和旧运行数据，M1-G2全部验收后暂停人工审查。
