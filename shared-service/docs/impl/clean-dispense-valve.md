# 前置清洗排液阀

[清洗阀上下文](<../../src/application/actions/clean-valve-context.ts>)按[排液阀规格](<../spec/liquid-path-and-cleaning.md>)选择取液或排液参数。排液阀承接原期限等待，完整成功后进入 parallel_dispense。[双泵候选](<clean-parallel-pump.md>)及[私存提交](<clean-parallel-pump-commit.md>)承接双泵阶段，[双泵发送](<clean-parallel-pump-executor.md>)已接入，完整添加驱动仍待接入。

## 阶段与内容前提

完整 CleanStage 静态表装配两个具体阶段类，其余阶段返回未支持。取液类继续要求空针筒，使用 intake_us；排液类要求期限已清空，使用 dispense_us。

排液类通过[共用内容检查](<../../src/application/actions/pre-clean-context.ts>)核对已知液路、清洗液来源和批次，并按精确分数检查固定名义量。XYZ 位置、参考和停止依据须对应废液位及下针深度，阀就绪及完整设备依赖须匹配。

排液类承接单一来源依赖，复核固定来源、批次及来源版本。库存身份和版本沿用取液结算值，切阀不读写库存。后续泵预留前复核当前库存。

## 两实体与发送

[CleanValveReservation](<../../src/application/tasks/clean-valve-transition.ts>)从本次上下文取得下一阶段。排液阀预留保留 dispense_valve，并设置两级在途。完整成功后进入 parallel_dispense，清空两级在途，并刷新设备依赖。

针筒内容、来源依据及预算保持原值，来源依赖继续保留。阀输出和整体液路按原规则先退为未知，再由原终态确认。

[阀私存匹配](<../../src/infrastructure/persistence/business-valve-matching.ts>)在预留时按当前阶段重算，在结算时从原 valve_before 重建同一阶段。原发送意图、登记及终态须匹配原预留。

[原清洗阀入口](<../../src/application/tasks/clean-valve-executor.ts>)复用两实体刷盘门禁和事实保存。同步失败保留此前发布状态，登记保存失败后仍保留原终态。正式恢复后拒绝旧排液阀结算。

## 验证入口

[连续模拟测试](<../../tests/application/clean-intake-pump-executor.test.ts>)串联定位、取液阀、取液泵、原期限等待和排液阀。清洗排液输出设为 1700 μs，区别于通用阀的 1500 μs。完整重放核对双泵阶段、来源依赖及库存原值。

新增 6 项测试覆盖提前切阀、旧请求及错误内容；来源依赖丢失、位置或期限不符均拒绝。故障路径覆盖同步前不发送、登记及结算失败、篡改下一阶段或内容，以及正式恢复拒绝原结算。

第 2 轮通过 5 个文件、70 项测试。回归覆盖清洗取液、等待、原清洗阀候选及持久化，以及清洗和加水阀发送。类型检查、构建及 107 份 Schema 生成通过。lint 为 0 条错误、95 条复杂度警告。
