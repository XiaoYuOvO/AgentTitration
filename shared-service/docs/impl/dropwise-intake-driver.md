# 滴加来源取液连续驱动

[DropwiseIntakeDriver](<../../src/application/tasks/dropwise-intake-driver.ts>)按[来源取液驱动规格](<../spec/dropwise-intake-driver.md>)复用原传输阶段循环，将已准备的Source/Lift推进到Aspirate/Done。驱动返回当前任务和末次抬针关联，父滴加尚未完成。

## 上下文与装配

[专用上下文](<../../src/application/tasks/dropwise-intake-driver-context.ts>)用完整TransferStage静态读取器表捕获原滴加领域对象。Lift、Move、Lower和Valve使用来源create，Pump使用createAspirate，LiftAfter及Done使用createIntakeLift。每次读回保留固定定义并核对原动作、下标和传输节点。

位置决策分别调用DropwiseSourcePositionContext及DropwiseIntakeLiftContext，查询资格复用原来源查询上下文。Done由DropwiseTargetContext复核已吸内容、安全高度、份内剩余量、预算及返回行程；调用方再提交目标准备。

固定Scope装配原来源位置、查询、取液阀、取液泵和吸液后抬针执行器。共用DispenseAction显式加入Dropwise，原加水和添加装配保持原值，完整阶段循环无需新增分支。

## 计量与故障

吸液仍通过原三实体预留和成功结算，精确扣减来源库存并保存针筒内容，刷新设备与来源库存依赖。每步任务和设备增量沿原循环核对，库存数量由原吸液执行器及私存重算负责。

份下标、份量、份内与累计已送量和目标预算保持。[前份期限](<dropwise-next-portion.md>)从来源定位经吸液单元传至安全抬针及目标准备，补取过程不会重新起算。

初始版本、动作、子节点或预算失配返回普通拒绝，忙碌调用也拒绝；运行期间首个失败保留原错误并阻塞实例。同步失败或UNKNOWN保留已发布状态及未结算的三实体预留，阻止继续抬针。请求与快照引用沿原共用核心隔离。

## 验证入口

[连续取液测试](<../../tests/application/dropwise-intake-driver.test.ts>)从独立模拟Pico的真实来源准备进入，覆盖空内容与分数余液、原期限跨后续份补取、返回任务继续目标准备，以及库存、计量、预算、安全位置、末次关联和完整重放。

关键故障覆盖初始拒绝、同步前旧值、忙碌和输入隔离、首次推进及吸液预留失败、吸液结算失败和UNKNOWN保留。原滴加定位、吸液、抬针及添加和加水驱动作为关键回归。

首轮关键验证6个文件、53项通过：新增连续取液9项、原滴加来源定位9项、吸液泵8项、吸液后抬针8项、添加来源取液9项、加水排液连续驱动10项。后续份用例在原期限前1ms完成连续补取并提交目标准备，证实取液未误用排液门控。类型检查、构建及145份契约生成通过，lint为0错误、153条警告，警告数保持原值。

[目标排液驱动](<dropwise-dispense-driver.md>)承接已准备目标传输，按原期限等待并连续排液及抬针。[完整滴加父驱动](<dropwise-driver.md>)串联取排液及可选[后置清洗](<dropwise-post-clean-driver.md>)，正式装配见[滴加运行会话](<runtime-dropwise-service.md>)，M1-G2全部验收后暂停人工审查。
