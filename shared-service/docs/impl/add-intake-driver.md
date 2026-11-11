# 添加来源取液连续驱动

[AddIntakeDriver](<../../src/application/tasks/add-intake-driver.ts>)按[来源取液规格](<../spec/add-intake-driver.md>)串联定位、查询、切阀、取液和安全抬针。入口承接已准备的 Source/Lift，返回未完成父添加及 Aspirate/Done。

## 上下文与装配

[专用上下文](<../../src/application/tasks/add-intake-driver-context.ts>)通过完整 TransferStage 读取器表捕获当前领域对象。来源阶段使用 create，泵阶段使用 createAspirate，已取液阶段使用 createIntakeLift。原固定定义、动作身份、下标及来源传输节点在每次读回时核对。

位置决策分别使用原来源定位和取液后抬针上下文。查询资格使用 AddSourcePositionQueryContext；只有原位置错误表示资格不成立，其他异常阻塞。Done 复用目标准备的 AddTargetContext，再核对已吸内容、安全位置和返回行程。

AddIntakeScope 在构造时装配原执行器。Lift、Move、Lower 绑定来源定位，LiftAfter 绑定取液后抬针。查询、阀和泵保持来源专用入口。

## 状态与库存

[共用核心](<dispense-driver-core.md>)继续执行原阶段循环。取液泵使用原三实体预留与成功结算，任务和设备的版本各增加 2。库存身份、版本、剩余量及占用由原执行器和私存核对。

完整成功后，库存扣减本批名义体积，针筒保存药品来源和精确内容。目标预算及已送量保持原值。驱动返回原末次抬针关联，随后由调用方提交目标准备。

存储失败或 UNKNOWN 保留未结算预留，驱动保留原错误并阻止后续调用。取液未确认时不再抬针，剩余库存及目标预算保持原值。

## 验证入口

[连续驱动测试](<../../tests/application/add-intake-driver.test.ts>)从独立模拟 Worker 已完成清洗和来源准备的状态开始。单次调用取液至 Done，核对 2500 纳升内容及库存扣减。返回任务继续提交目标准备，再通过目标排液驱动完成本批排液。两次完整重放分别核对取液后和排液后的当前实体。

故障验证覆盖初始坏身份或预算、同步前可见性、忙碌及调用方修改隔离。推进、查询、阀泵预留或取液结算失败均阻止后续发送。UNKNOWN 保留原剩余库存及 2500 纳升占用，并通过完整重放核对。

首轮关键验证通过 8 个文件、75 项测试，其中新增连续取液测试 9 项。类型检查、构建及 121 份 Schema 生成通过。lint 为 0 条错误、116 条复杂度警告，警告总数保持原值。
