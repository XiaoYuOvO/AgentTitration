# 添加首次来源取液阀

[添加取液阀上下文](<../../src/application/actions/add-intake-valve-context.ts>)按[取液阀规格](<../spec/add-intake-valve.md>)承接来源下针后的 valve。成功后父添加进入 Aspirate，传输进入 pump。[添加取液泵](<add-intake-pump.md>)承接实际取液。

## 当前来源与位置

上下文复用[来源共用上下文](<../../src/application/actions/add-source-context.ts>)的身份、当前批次及唯一累计预算检查。来源和库存捕获版本从原进度取得。针筒须已知为空，完整取液依赖须匹配当前设备。

VALVE 能力、许可和设备状态使用原阀门禁。XYZ 位置须等于固定来源及动作 depth_z，并且均已确认停止。参数采用 transfer_valve.intake_us 及 settle_ms。

## 预留和成功结算

[添加阀预留](<../../src/application/tasks/add-intake-valve-transition.ts>)使用原 ValveUnit 及两实体候选。单元采用传输子节点，父和子进度保存本单元在途身份。阀输出和整体液路退为未知候选，空针筒内容保持原值。

成功结算复用原阀事实核对和液路投影。原预留基值提供针筒内容及来源依据。匹配命令的完整成功终态更新输出和阀版本，清空两级在途并发布 Aspirate/pump。

结算刷新完整取液依赖，保留药品来源和库存捕获版本。选量、确认量和预算保持原值。库存由实际取液阶段复核和更新。

## 私存、发送与恢复

[阀工厂](<../../src/application/tasks/valve-reservation.ts>)按动作分派，添加再按完整 AddStage 表分派。Source 使用添加取液阀构造器，其余父阶段见[共用阀工厂](<valve-effect-commit.md#契约与私存重算>)。

[添加阀执行器](<../../src/application/tasks/add-intake-valve-executor.ts>)固定 Source 及传输节点范围，复用原 ValveExecutor。预留刷盘后才发送 VALVE，原登记及终态持久化后再提交成功结算。

私存匹配器从原任务、设备及 valve_before 重建候选。实时提交和重放使用同一工厂。UNKNOWN 保留预留并阻塞执行器。正式恢复中断任务，旧阀候选不能继续推进。

## 验证入口

[纯候选测试](<../../tests/application/add-intake-valve.test.ts>)覆盖取排液阀配置、来源位置及完整依赖。非空针筒、陈旧依赖和错误配置阻止预留。错误输出、阀版本和稳定时长，以及 UNKNOWN 终态阻止成功结算。

[发送与持久化测试](<../../tests/application/add-intake-valve-executor.test.ts>)通过[模拟夹具](<../../tests/fixtures/add-intake-valve.ts>)完成独立 Worker 清洗、准备、来源定位和切阀。完整日志用于重放及同内容重试。

故障用例覆盖同步前零发送、结算同步失败和 UNKNOWN 保留预留。预留及结算的来源依赖、下一阶段篡改在私存与合法哈希重放中拒绝。恢复用例从尚未提交的阀候选开始，核对正式恢复后的拒绝及状态保持。

篡改测试在切阀前发送一次 PING，为耗时的写入拒绝检查保留保活窗口。合法哈希重放在设备发送完成后检查，各阶段使用当时保存的日志前缀。实际运行会话的定时保活沿用原装配。

关键验证通过 5 个文件、45 项测试，其中新增 12 项。回归覆盖原清洗阀发送、加水阀发送及清洗阀持久化。类型检查、构建及 111 份 Schema 生成通过。lint 为 0 条错误、100 条复杂度警告。共用来源上下文另通过原定位 17 项兼容测试。
