# 滴加份内实际排液泵

[排液泵预留和结算](<../../src/application/tasks/dropwise-dispense-pump-transition.ts>)承接Dispense/pump，按本次selected_steps排液，成功后停在Dispense/lift_after。份内与累计用量同时增加，目标预算转为已用，精确余液保留。

## 上下文和命令

[共用目标上下文](<../../src/application/actions/dropwise-target-context.ts>)保留Target入口，增加限定Dispense的createDispense。两入口通过内部capture核对当前父阶段，复用固定分份、份内正选量、零确认量、唯一预算和来源批次标定检查。

[泵上下文](<../../src/application/tasks/dropwise-dispense-pump-context.ts>)限定传输Pump，复核完整intake依赖、同来源批次可信内容及容量。XYZ须停止在固定目标管深度，原syringeDispenseCommand复核针筒能力、参考、行程、许可、阀输出与版本。inspectInterval只读返回Waiting或Ready；create及原泵工厂强制要求Ready，早到零预留零发送且执行器可重试。期限传递见[下一份门控](<dropwise-next-portion.md>)。

排液位移为选量乘负的固定资源方向。adjustVolumeNl使用完整固定标定计算精确余量，允许保留后续份量及不足一个脉冲的余液。

## 两实体与计量

预留复用SyringePumpUnit及原未知候选规则，绑定两级pending，当前份内量、累计量和已预留预算保持。next_progress保存已确定的成功计量与传输阶段，成员效果指向固定目标管，并保留带符号requested_steps；份间期限在成功结算时确定。

完整成功时，份内量及累计量各加selected_steps，确认量设为选量，传输转LiftAfter；份下标、份量、批次和原传输节点保持。node_index加1，两级pending及inflight清空。唯一预算used增加本次量，reserved相应扣减。

原projectSyringeSuccess核对完整PUMP OK事实与派发绑定，settledDispenseDevice保存CommandDerived精确剩余内容，保留原来源批次、阀及其他液路字段，并刷新完整设备依赖。来源库存保持。

固定分份检查限定本次排液前的份尚未送满；成功后份内量可以等于份量。非最终满份按[批次收尾规则](<dropwise-batch-finish.md#一次保存期限>)保存结算now_ms加固定间隔的截止点，部分份和最终份为null；抬针及后续交接原值保留期限。

## 发送与持久化

[工厂](<../../src/application/tasks/pump-reservation.ts>)用完整DropwiseStage表仅装配Dispense类。[薄执行器](<../../src/application/tasks/dropwise-dispense-pump-executor.ts>)浅继承原PumpExecutor，独立范围限定当前任务版本、Dispense、动作身份及传输节点。

原business-pump-matching用pump_before和同一工厂重算私存及日志候选，无新增Schema或事件。预留刷盘后发送，登记、观测持久化后再结算发布。重复回执不重复计量；UNKNOWN及两阶段同步失败保留此前已发布状态，恢复后旧候选被拒绝。

## 验证入口

[纯候选测试](<../../tests/application/dropwise-dispense-pump.test.ts>)覆盖直接内容复用和完整补取后的切阀入口、余液保留、第四份局部排液与恰好送满、等价有理数和相反方向、位置阀及内容依赖前提、预算阶段错误、部分脉冲/旧版本/UNKNOWN和捕获隔离。

[独立模拟Pico测试](<../../tests/application/dropwise-dispense-pump-executor.test.ts>)从两条真实入口实际切阀后排液，核对两层计量、预算和针筒位置、精确余液、来源库存、完整重放及幂等。主要故障覆盖同步前零发送和范围拒绝、两阶段份内量/预算/内容/来源依赖篡改在私存与合法哈希重放拒绝、两阶段同步失败、UNKNOWN及正式恢复后拒绝旧成功结算。

本功能候选9项、实际发送及持久化8项通过，覆盖部分份、非最终满份和最终份的期限规则。预留与结算的10种合法结构篡改均在私存及合法哈希重放拒绝；联合回归和构建结果见[收尾验证说明](<dropwise-batch-finish.md#验证入口与范围>)。

[排液后抬针](<dropwise-dispense-lift.md>)承接已确认的Dispense/lift_after，抬至安全高度后保存Done；随后经[收尾提交](<dropwise-batch-commit.md>)和[下一份选择](<dropwise-next-portion.md>)继续准备。各阶段由[完整滴加父驱动](<dropwise-driver.md>)串联，正式装配见[滴加运行会话](<runtime-dropwise-service.md>)。
