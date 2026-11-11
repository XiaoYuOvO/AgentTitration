# 添加目标排液阶段驱动

## 范围与入口

AddDispenseDriver 通过[共用核心](<dispense-driver-core.md>)串联已准备目标批次的定位、查询、切阀、排液和抬针。入口为 AddStage.Target、TransferStage.Lift，返回时为 Dispense/Done，父添加保持未完成。[批次收尾](<add-batch-finish.md>)承接返回任务，后清洗及[父动作收尾](<add-completion.md>)由外层添加驱动负责。

当前范围保持首次批次。请求按 ActionType.Add 绑定任务版本、动作身份和目标传输节点。结果及有限错误联合沿用共用排液驱动类型。构造参数使用原执行器依赖和 UUID 工厂。

## 专用上下文

AddDispenseContext 实现共用受控接口，保存本次 AddTargetContext 和原固定任务定义。每次读回复用原定义及当前任务、设备。原领域上下文负责运行状态、无在途、首次批次、药品来源、目标、标定及唯一预算核对。

传输阶段使用完整静态读取器表：

| 子阶段 | 领域捕获入口 |
|---|---|
| Lift、Move、Lower、Valve | AddTargetContext.create |
| Pump | AddTargetContext.createDispense |
| LiftAfter、Done | AddTargetContext.createDispenseLift |

初始须为 Target/Lift 且任务版本匹配请求。每次读回须保持原任务、动作下标、动作身份和目标传输节点。领域结构错误转换为共用 InvalidState；初始普通拒绝，运行期间阻塞。

位置决策复用 AddTargetPositionContext 或 AddDispenseLiftContext。查询资格复用 AddTargetPositionQueryContext，只在原支持的目标定位阶段采用。原 WaterPositionError 和 TransferPositionError 表示资格不成立，其他异常继续阻塞。排液后抬针保持原版本前提。

Done 使用 AddBatchContext.create 再核对空针筒、预算、XYZ 安全位置及设备前提，返回当前已提交任务。驱动保留库存、来源依据和原液路完成记录，目标泵结算负责预算及余量变化。

## 固定执行器与发布

AddDispenseScope 在构造时装配执行器。Lift、Move、Lower 共用 AddTargetPositionExecutor，LiftAfter 使用 AddDispenseLiftExecutor。查询使用 AddTargetPositionQueryExecutor，阀及泵使用原添加排液执行器。

阶段循环、请求隔离、查询关联、UUID 分配、版本增量和失败阻塞沿用共用核心。全部预留、原事实和成功结算仍通过原执行器保存。成功返回原安全抬针关联，调用方可据此核对末次位置提交。

## 验证

独立 Worker 从实际取液、抬针和目标准备后进入驱动。单次调用须完成目标定位、查询、阀、泵及抬针。核对药品来源、精确空针筒、已送量、预算、库存原值、父未完成和完整重放。返回任务须能继续提交原批次收尾。

验证初始身份、预算或阶段失配在发送前拒绝。同步前原状态可见，忙碌调用拒绝，外部请求及快照修改保持隔离。首个推进及中途阀泵预留失败均阻止后续发送。查询刷新失败阻止继续平移和排液。UNKNOWN 沿用原预留保留及驱动阻塞规则。

回归共用核心、完整加水、添加目标定位及排液执行器。运行 `npm run typecheck`、`npm run generate` 和 `npm run lint`。Vitest 按文件使用 forks、单 Worker 和 8 GiB 堆上限。最多 3 轮关键验证，方案与实现分别提交。
