# 滴加目标排液阀

[排液阀上下文](<../../src/application/actions/dropwise-dispense-valve-context.ts>)按[目标排液阀规格](<../spec/dropwise-dispense-valve.md>)承接Target/valve。完整成功后进入Dispense/pump，针筒内容、固定份进度、预算预留和来源库存保持原值。

## 位置与内容

上下文消费共用DropwiseTargetContext，沿用固定分份、份内选量、唯一预算及来源批次标定检查。可信内容只须覆盖本次排液量，可继续保留后续份量和分数余液。

传输只接受Valve。设备须就绪，针筒状态和完整intake依赖满足共用前提；XYZ参考、位置及停止依据有效，且位于固定目标管与布局深度。

命令使用固定transfer_valve.dispense_us、settle_ms及当前阀版本。配置缺失或与取液输出相同时拒绝；结构错误映射为WaterValveError.InvalidState，当前前提不足使用PreconditionFailed。

## 两实体预留与结算

[预留和结算](<../../src/application/tasks/dropwise-dispense-valve-transition.ts>)复用原ValveUnit和valve_before基值。预留保存Target/valve的两级在途，阀和整体液路变为未知候选，针筒内容保留。

完整下一进度保存Dispense/pump，父node_index加1。完整OK事实须匹配身份、输出、递增阀版本和稳定时长；结算清空在途并刷新完整intake依赖。

本次不计排液预算，不改变选量、确认量、份内或累计已送量、批次及库存。原内容大于本次选量时保持原值。

## 工厂与发送

[阀工厂](<../../src/application/tasks/valve-reservation.ts>)在完整DropwiseStage表中为Target装配排液类，Source保持原取液类。私存预留、结算和日志重放使用同一工厂重算全部替换。

[执行器](<../../src/application/tasks/dropwise-dispense-valve-executor.ts>)浅继承原ValveExecutor，独立范围限定Target、当前任务版本、动作身份及目标传输节点。预留刷盘后才发送，意图、登记、观测与结算沿用原顺序。

UNKNOWN或同步失败保留此前发布状态，已预留预算和内容保持。正式恢复中断任务，旧切阀预留不能推进恢复后的实体。

## 验证入口

[纯候选测试](<../../tests/application/dropwise-dispense-valve.test.ts>)覆盖直接复用与来源补取两条入口、固定排液配置、第四份非零进度、两级预留和成功交接、位置及内容前提、预算和配置、输出与版本及稳定时长、UNKNOWN、捕获隔离和实体变化。

[发送及持久化测试](<../../tests/application/dropwise-dispense-valve-executor.test.ts>)通过独立模拟Pico完成前序定位再切阀，核对实际输出、份内预算和可信内容原值、完整重放及回执幂等。主要故障覆盖同步前零发送和范围拒绝、份量/预算/下一阶段/来源依赖篡改的私存及合法哈希拒绝、两阶段同步失败、UNKNOWN及恢复后拒绝旧候选。

当前验证覆盖6个文件、55项，均通过：本轮候选7项、实际发送与持久化8项、目标定位9项、来源取液阀9项、原添加排液阀7项、原加水阀15项。

类型检查、构建及141份契约生成通过；lint为0错误、148条警告。篡改压力测试在检查之间发送PING保活，沿用原添加阀测试安排；全部8种篡改均通过结构校验，随后由业务重算拒绝。

[实际排液泵](<dropwise-dispense-pump.md>)承接Dispense/pump并结算份内用量和精确余液；[完整滴加父驱动](<dropwise-driver.md>)继续串联抬针及份间交接，正式装配见[滴加运行会话](<runtime-dropwise-service.md>)。
