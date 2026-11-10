# 加水取排液阀候选

[WaterValveReservation](<../../src/application/tasks/water-valve-transition.ts>)已接入加水取排液阀的预留与成功结算。候选遵守[取排液阀规格](<../spec/water-valve-transition.md>)。[阀两实体提交](<valve-effect-commit.md>)负责私存重算与重放，[阀执行器](<water-valve-executor.md>)负责命令派发和事实结算。服务准入见[单加水运行会话](<runtime-water-service.md>)。

## 固定参数与受控前提

[动作快照](<../../../contracts/src/simulation-snapshot.ts>)增加可选 transfer_valve。新[快照工厂](<../../src/infrastructure/simulation/snapshot-fixture.ts>)固定取液输出 500 µs、排液输出 1500 µs、稳定时长 500 ms。参数参与规范内容哈希。

旧快照可省略该对象，结构校验保留原内容与哈希。阀候选要求固定参数已存在。[资源语义校验](<../../src/domain/simulation-snapshot-resources.ts>)复用取排液输出的范围及差异检查。

[WaterValveContext](<../../src/application/actions/water-valve-context.ts>)核对固定动作与父子进度。子阶段为 valve，来源为固定水源。取排液方向采用静态完整处理器表。

排液父阶段为 target，方向为 dispense。当前定位依赖须匹配，三轴参考与停止依据须有效，目标位置及深度须已到位。取液父阶段为 source，方向为 aspirate，安全高度及预算前提见[取液阀说明](<water-intake-valve.md>)。

[阀共用校验](<../../src/application/actions/valve-context-support.ts>)复核通信、许可、阀能力和位置停止依据，上下文另核对阀版本。只读命令固定为 VALVE，参数取自 transfer_valve。本次依赖包含位置、阀及液路版本；取液另保留针筒资源及来源库存依赖。

## 预留与成功结算

[阀共同函数](<../../src/application/tasks/valve-transition-support.ts>)装配完整 DeviceUnit 和任务、设备两实体替换值。父子 pending_unit_id 及 inflight_unit 绑定同一单元，当前阶段保持原值。任务存储版本、task_version 和 progress_seq 各增加 1。

设备和液路版本增加，阀输出退为 operation_unknown，旧输出保留为候选。针筒内容、资源位置及来源事实保持原值。成功子阶段为 pump，取液父阶段为 aspirate，排液父阶段为 dispense。父 node_index 增加 1。

结算先比较当前两实体与原预留，再核对派发、原实例、通信代次、编号及刷盘事件身份。原终态须为 OK、F、OUTPUT，输出、版本和稳定时长须匹配命令。

输出投影复用[设备状态构造](<../../src/application/device/prepare-device-state.ts>)。内部任务切换保留原来源、上一个完整动作及 invalidated_by，原有效跳过依据随液路版本更新。已有失效依据保持失效。

成功后清空两级在途标记并进入对应泵阶段，按取排液方向刷新依赖。取液同时保留来源库存依赖。输出采用终态的 command_derived 依据。预算、库存、针筒内容及确认脉冲保持原值。输出及嵌套进度均为冻结副本。

## 验证入口

[阀候选测试](<../../tests/application/water-valve-transition.test.ts>)的 17 项测试通过。验证覆盖以下主路径：

- 命令使用固定通用阀参数，预留保存旧输出候选。
- 成功后进入泵阶段，预算、针筒及来源依据保持原值。
- 未知内容与已有失效记录保留，旧跳过依据不会恢复有效。
- 错误位置、依赖、许可、阶段、来源和缺失参数均拒绝准备。
- REJECTED、未完成观察、UNKNOWN、错误身份及非完整输出事实均拒绝结算。
- 非零下针和零位移下针后均可构造排液阀候选。

[共用夹具](<../../tests/fixtures/water-valve.ts>)生成已到位上下文和关联完整的阀成功事实。[快照测试](<../../tests/simulation/snapshot-fixture.test.ts>)另验证参数范围、取排液区别，以及旧快照省略参数后保持原格式与哈希。

前置清洗及阀共同函数的 7 个文件、87 项兼容回归通过，覆盖清洗定位、查询、发送及加水取排液阀。类型检查与构建通过，lint 为 0 条错误、94 条复杂度警告。[完整加水驱动](<water-driver.md>)已串联取排液泵及库存结算。
