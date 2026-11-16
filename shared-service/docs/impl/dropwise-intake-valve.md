# 滴加来源取液阀

[取液阀上下文](<../../src/application/actions/dropwise-intake-valve-context.ts>)和[两实体预留及结算](<../../src/application/tasks/dropwise-intake-valve-transition.ts>)按[来源阀规格](<../spec/dropwise-intake-valve.md>)将 Source/valve 推进为 Aspirate/pump。切阀保留补取量、固定份状态、预算、库存及原针筒内容。

## 当前前提

DropwiseIntakeValveContext 消费原 DropwiseSourceContext，继续核对固定定义、当前 Running/Source、分份累计与预算、补取量、来源批次和标定及完整来源库存依赖。传输只接受 Valve，原定位结构错误映射为 WaterValveError.InvalidState。

设备和阀须就绪，XYZ 均具有有效参考、已知位置和已确认停止依据，且处于固定网格来源和下针深度。同来源同批且不足一个完整脉冲的分数余液保持原值。阀命令使用取排液配置的 intake_us、settle_ms 和当前阀版本；配置缺失或两种输出相同时拒绝。

## 预留和发送

[取液阀执行器](<../../src/application/tasks/dropwise-intake-valve-executor.ts>)复用原 ValveExecutor。完整 ActionType 和 DropwiseStage 静态表目前只为 Source 装配新工厂，其他阶段保持未支持。来源范围核对当前任务版本、动作身份及传输子节点。

预留保存完整下一进度和父、子两级在途。阀与整体液路采用原未知候选，针筒内容保留。预留刷盘后才发送 VALVE；登记和终态持久化后，以原 valve_before 基值结算。

完整成功须匹配派发身份、输出、递增阀版本和稳定时长。结算清空在途，刷新完整 intake 依赖，份下标、份内及累计已送量、批次和传输选量保持。私存预留、结算及重放均经同一工厂重算。

## 验证入口

[候选测试](<../../tests/application/dropwise-intake-valve.test.ts>)覆盖空内容与分数余液、两级预留及成功交接、来源位置和停止、旧依赖及配置、错误输出、旧版本、非负但不足的稳定时长、UNKNOWN，以及捕获隔离与预留变化拒绝。

[执行测试](<../../tests/application/dropwise-intake-valve-executor.test.ts>)从真实检查、补取准备及独立模拟 Pico 来源定位开始，覆盖完整 VALVE 成功、内容及份状态原值、完整重放及原回执、同步前零发送、范围拒绝、预留/结算篡改在私存和合法哈希重放中拒绝、两阶段同步失败冻结、UNKNOWN 保留在途及正式恢复后的旧候选。

当前验证通过：纯候选 6 项、模拟取液阀执行 9 项、来源定位 9 项、原添加取液阀 7 项、加水阀 15 项及清洗取液阀 8 项，共 54 项关键测试与回归。首轮验证通过；类型检查、139 份契约生成及 lint 通过，lint 为 0 错误、141 条警告。

[来源取液泵](<dropwise-intake-pump.md>)承接 Aspirate/pump，完整成功后进入安全抬针阶段。完整串联由[取液驱动](<dropwise-intake-driver.md>)负责，正式装配见[滴加运行会话](<runtime-dropwise-service.md>)。
