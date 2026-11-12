# 添加目标排液阶段驱动

[AddDispenseDriver](<../../src/application/tasks/add-dispense-driver.ts>)按[连续排液规格](<../spec/add-dispense-driver.md>)串联目标批次定位、查询、切阀、排液和抬针。入口为 Target/Lift，返回时为 Dispense/Done，父添加保持未完成。调用方随后提交[批次收尾](<add-batch-finish.md>)。

## 固定上下文与阶段

[添加排液上下文](<../../src/application/tasks/add-dispense-context.ts>)通过原 AddTargetContext 核对固定任务、当前批次、来源、标定、目标和预算。完整静态读取器表分别使用 create、createDispense 和 createDispenseLift，区分排液前后确认量及预算。

初始核对 Target/Lift 和请求任务版本。阶段读回核对原动作、下标及传输节点，继续复用原固定任务定义。原 TransferPositionError 转换为共用 InvalidState。初始失配普通拒绝，运行期间失配阻塞驱动。

定位决策沿用原目标定位及排液后抬针上下文。查询资格使用 AddTargetPositionQueryContext，按原支持范围检查药品内容和完整依赖。已分类的位置错误表示资格不成立；其他异常阻塞。Done 通过 AddBatchContext 再核对空针筒、预算和安全位置。

## 执行器与提交

AddDispenseScope 在构造时固定装配原执行器。Lift、Move、Lower 共用目标定位执行器，LiftAfter 使用排液后抬针执行器。查询、阀和泵分别使用原添加入口。

[共用核心](<dispense-driver-core.md>)继续负责请求隔离、版本增量、查询关联及失败阻塞。原执行器负责全部预留、发送事实及成功结算。排液成功后确认本批已送量并结算预算，库存及来源依据保持原值。

返回任务保留 Dispense/Done，结果包含原安全抬针关联。批次收尾、后置清洗及父动作收尾由外层流程承接。累计量及下标由[多批次约束](<add-multiple-batches.md>)核对。

## 验证入口

[连续驱动测试](<../../tests/application/add-dispense-driver.test.ts>)复用实际清洗、药品取液、抬针和目标准备后的 Worker。单次调用核对目标定位、原锚点查询、切阀、排液及安全抬针。已送量、精确空针筒、库存及来源依据须匹配，完整重放核对当前实体。成功返回任务继续提交原批次收尾，再次重放。

故障测试覆盖初始错误身份或预算、同步前不可见、忙碌、外部请求及快照隔离。首个推进、中途阀泵预留、查询刷新同步失败均阻止后续发送。UNKNOWN 排液保留在途、预算占用和未知液路，驱动阻塞并保留原错误。

首轮关键验证通过 8 个文件、75 项测试，其中新增连续排液测试 8 项。类型检查、构建及 119 份 Schema 生成通过。lint 为 0 条错误、116 条复杂度警告，警告总数保持原值。
