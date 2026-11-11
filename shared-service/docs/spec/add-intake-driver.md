# 添加来源取液阶段驱动

## 范围与入口

AddIntakeDriver 通过[共用阶段核心](<dispense-driver-core.md>)串联已准备来源批次的定位、查询、切阀、取液和安全抬针。入口为 Source/Lift，返回时为 Aspirate/Done，父添加保持未完成。[目标准备](<add-target-preparation.md>)及[目标排液驱动](<add-dispense-driver.md>)承接返回任务。

当前范围保持首次批次。请求按 ActionType.Add 绑定任务版本、动作身份和来源传输节点。结果及闭合错误沿用共用驱动类型。构造参数使用原执行器依赖和 UUID 工厂。

## 专用上下文

AddIntakeDriverContext 保存本次 AddSourceContext 和固定任务定义。每次读回复用原定义，核对当前任务、设备及原请求身份。来源、首次批次、唯一预算、标定和选量沿用原领域上下文保证。

完整 TransferStage 读取器表固定装配以下入口：

| 子阶段 | 领域捕获入口 |
|---|---|
| Lift、Move、Lower、Valve | AddSourceContext.create |
| Pump | AddSourceContext.createAspirate |
| LiftAfter、Done | AddSourceContext.createIntakeLift |

初始须为 Source/Lift，任务版本匹配请求。后续读回保留原动作身份、下标及来源传输节点。TransferPositionError 转换为共用 InvalidState，初始普通拒绝，运行期间阻塞。

来源定位决策使用 AddSourcePositionContext；取液后抬针使用 AddIntakeLiftContext。查询资格使用 AddSourcePositionQueryContext，只处理原支持的来源定位阶段。WaterPositionError 和 TransferPositionError 表示查询资格不成立，其他异常继续阻塞。

Done 使用目标准备的 AddTargetContext.create 再核对已吸内容、安全位置、预算及返回行程。驱动返回当前已提交任务和末次抬针关联，目标准备仍由调用方单独提交。

## 执行器与状态

AddIntakeScope 在构造时固定装配原执行器。Lift、Move、Lower 共用 AddSourcePositionExecutor；LiftAfter 使用 AddIntakeLiftExecutor。查询、阀和泵分别使用原添加来源查询、取液阀及取液泵入口。

取液泵使用原三实体预留和结算。成功后扣减来源库存、释放本批占用并确认针筒精确体积，刷新库存版本及完整父依赖。目标预算及 delivered_steps 保持原值。

共用循环继续核对每步任务和设备的版本增量。泵成功的两者增量均为 2；库存前提、版本和数量由原取液执行器及私存重算负责。运动、查询及切阀保持原增量和位置关联规则。

驱动复制请求与快照引用。初始失配在发送前拒绝，忙碌调用拒绝。运行期间首次失败保留原代码并阻塞后续调用。UNKNOWN 或未持久化结算保留三实体预留，库存剩余量及预算保持原值，停止后续抬针。

## 代码与验证

上下文放在 application/tasks/add-intake-driver-context.ts，固定装配放在 add-intake-driver.ts。共用核心与原执行器沿用原代码。按完整静态阶段表和具体类分派。

独立 Worker 从已完成前置清洗和来源准备的状态进入。单次调用完成来源定位、查询、切阀、取液和抬针，核对精确内容、库存扣减、依赖版本及父未完成。返回任务继续提交目标准备并执行目标排液，完整重放核对当前实体。

关键故障覆盖初始身份或预算失配、同步前可见性、忙碌及输入隔离。首个推进、中途阀泵预留、查询刷新、取液成功结算同步失败均阻止后续发送。UNKNOWN 保留原剩余库存及本批占用。

回归原来源定位、取液阀、取液泵、取液后抬针、目标排液及加水连续驱动。运行 `npm run typecheck`、`npm run generate` 和 `npm run lint`。Vitest 按文件使用 forks、单 Worker 和 8 GiB 堆上限。关键验证最多 3 轮，方案与代码分开提交。
