# 滴加排液后安全抬针

[抬针上下文](<../../src/application/actions/dropwise-dispense-lift.ts>)承接实际排液后的Dispense/lift_after。沿用原定位核心，抬到安全高度0后保存Dispense/done，份内用量、累计用量、预算与精确余液保持。

## 已确认捕获

[共用目标上下文](<../../src/application/actions/dropwise-target-context.ts>)增加createDispenseLift，限定Dispense且确认量等于正选量。原Target及Pump入口继续限定零确认量。

已确认入口把当前份内及累计已送量各减本次选量，重建排液前分份状态，用原dropwisePortionMatches核对固定分份。当前份可部分送达或恰好送满，选量仍受当前份及总量约束。唯一预算used等于当前累计量，全部预算无预留。

DropwiseDispenseLiftContext浅继承目标上下文，create限定LiftAfter，createDone限定Done。内容只核对可信、同来源同批和容量上限，允许空、后续份量及不足一个脉冲的分数余液；不再扣除或要求覆盖已排出的选量。

## 定位与进度

完整intake依赖、针筒已知位置和停止依据在决策前复核。设备通信、许可、模式以及Z参考、能力、版本、行程和参数沿用nextTransferPosition。

- 非零Z使用实际MZ抬至0。
- Z为0但停止依据未知时使用MZ0。
- Z为0且已确认停止时使用单任务position_advance，可以缺少Z运动版本。

[两实体预留](<../../src/application/tasks/dropwise-dispense-lift-transition.ts>)保存完整Done候选和两级pending，Z退为未知候选；完整终态事实结算后清空在途并刷新完整依赖。成功只增加父node_index并完成当前传输，针筒资源、内容、液路和来源库存保持。

[零位移推进](<../../src/application/tasks/dropwise-dispense-lift-advance.ts>)复用positionAdvanceDraft。原定位工厂为Dropwise.Dispense装配抬针类，支持运动和advance，query保持未支持。

## 发送及恢复

[薄执行器](<../../src/application/tasks/dropwise-dispense-lift-executor.ts>)浅继承PositionExecutor，独立范围限定Dispense/LiftAfter、当前任务版本、动作身份及传输节点。预留刷盘后发送，登记和终态分别持久化。

私存预留、结算、零位移推进和重放由原定位入口重算。UNKNOWN及同步失败保留此前发布状态；正式恢复中断任务，旧成功结算不能推进恢复后实体。

## 验证入口

[纯候选](<../../tests/application/dropwise-dispense-lift.test.ts>)与[实际发送及持久化](<../../tests/application/dropwise-dispense-lift-executor.test.ts>)从真实排液成功状态承接，覆盖份内计量保持、余液、MZ/MZ0/零位移、私存和合法哈希重放，以及关键同步失败与恢复路径。

当前7个文件、55项关键测试首轮通过：本轮候选10项、实际发送与持久化8项、滴加排液泵候选及执行各8项、取液抬针执行8项、原添加抬针候选6项及执行7项。类型检查、构建及141份契约生成通过；lint为0错误、149条警告，新增抬针前提方法1条复杂度警告。

份间等待和下一份选择继续接入，正式服务保持现有6类动作准入。
