# 前置清洗取液阀候选

[CleanValveReservation](<../../src/application/tasks/clean-valve-transition.ts>)构造首次前置清洗的取液阀预留与成功结算候选，遵守[取液阀规格](<../spec/liquid-path-and-cleaning.md>)。下针后可准备 VALVE 单元，完整成功后进入 aspirate。[清洗阀持久化](<clean-valve-commit.md>)已接入私存工厂、重放及恢复，[清洗阀执行器](<clean-valve-executor.md>)已接入派发及事实结算。

## 当前前提与命令

[前置清洗上下文](<../../src/application/actions/pre-clean-context.ts>)核对固定添加动作、父子身份及首次循环。清洗定位继续使用原阶段子集，错误导出保持原入口。

[CleanValveContext](<../../src/application/actions/clean-valve-context.ts>)的取液阶段类接受 intake_valve，[排液阶段类](<clean-dispense-valve.md>)接受 dispense_valve。取液阶段复核以下前提：

- 任务运行，无暂停、取消意图或在途单元。
- 针筒内容已知，精确体积为 0。
- 父进度保存的完整取液依赖匹配当前设备。
- 设备同步且空闲，运动许可及阀能力有效，阀版本已知。
- XYZ 参考和停止依据有效，位置等于固定废液位及下针深度。

阀命令采用固定 pre_clean.intake_us 和 valve_settle_ms。清洗使用完整[取液依赖](<../../src/application/actions/water-transfer-dependencies.ts>)，包含针筒、阀和液路版本。定位后缺少平台版本时，已匹配的 null 依赖可继续准备阀命令。

## 两实体候选

[阀共同函数](<../../src/application/tasks/valve-transition-support.ts>)装配单元及两实体替换值，复用加水的预留降级和终态投影。单元保留 Add 父进度类型，节点绑定清洗子节点。

预留保持 intake_valve 和父 node_index，设置两级 pending_unit_id 及 inflight_unit。设备和液路版本递增，阀输出退为未知，保留旧输出候选。针筒内容、位置及预算保持原值。

结算只接受原预留两实体，并核对操作、实例、通信代次和 Pico 编号。完整成功终态的输出、递增阀版本和稳定时长须匹配命令。

成功投影从切阀前液路恢复基值，避免沿用预留的未知状态。输出采用原终态依据，针筒内容及来源元数据沿用原值。清洗进入 aspirate，父 node_index 增加 1，两级在途标记清空。父依赖按结算后设备重新计算。

候选递归冻结，只包含任务和设备两实体。清洗双泵由后续阶段执行。

## 验证

[清洗取液阀测试](<../../tests/application/clean-valve-transition.test.ts>)的 14 项测试通过，覆盖以下主路径：

- 清洗阀参数独立于通用取排液阀参数。
- 预留设置两级在途标记，保持原阶段和空针筒内容。
- 完整成功后进入 aspirate，恢复已知液路并刷新完整依赖。
- 非空或未知针筒、旧依赖、错误位置和停止未知均拒绝准备。
- 错误阶段、旧预留实体及非成功终态均拒绝结算。
- 输出不符、旧阀版本及稳定时间不足均拒绝成功候选。

第 2 轮通过清洗及加水取排液阀的 3 个文件、37 项测试。共同函数另通过[清洗定位与加水兼容回归](<water-valve-transition.md#验证入口>)的 7 个文件、87 项测试。

类型检查、构建及 105 份 Schema 生成通过。lint 为 0 条错误、94 条复杂度警告。
