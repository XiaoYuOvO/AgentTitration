# 添加后置清洗首次排液阀

[后置排液阀发送器](<../../src/application/tasks/post-clean-dispense-valve-executor.ts>)按[后置排液阀规格](<../spec/post-clean-dispense-valve.md>)承接原期限等待。完整成功后进入 PostClean/parallel_dispense，保留清洗液内容、来源及已用添加预算。

## 已填充上下文与精确量

[PostCleanContext](<../../src/application/actions/post-clean-position.ts>)增加 createDispenseValve，限定 DispenseValve 和空期限。该入口复核固定添加身份、全量、唯一预算及合法循环下标。清洗液来源检查与 createFilled 共用，保留库存身份和版本。

createFilled 继续限定 Settle 和非空期限。原 create 继续核对药品来源及空期限。

[共用内容检查](<../../src/application/actions/pre-clean-context.ts>)增加 requireCleanContents，按指定的固定脉冲和 SYRINGE 标定计算名义量。内容来源和批次须匹配，液量按精确分数交叉乘比较。前置入口继续指定前置取液量，后置等待和排液阀指定后置取液量。

## 独立参数及阶段工厂

[清洗阀上下文](<../../src/application/actions/clean-valve-context.ts>)增加 createPostDispense。输出取 post_clean.dispense_us，稳定时长取 post_clean.valve_settle_ms。完整设备依赖、阀就绪及 XYZ 废液位检查复用原流程。

[静态阀工厂](<../../src/application/tasks/valve-reservation.ts>)为 PostClean 装配完整 CleanStage 表。IntakeValve 和 DispenseValve 分别使用具体工厂类，其他阶段返回未支持。

[清洗阀预留](<../../src/application/tasks/clean-valve-transition.ts>)增加 createPostDispense，共用原单元及两实体候选。预留保留排液阀阶段及清洗液内容，设置两级在途。完整成功按原阀前基值恢复液路，清除在途并进入 ParallelDispense。结算刷新设备依赖，保留清洗液来源和库存依赖。

## 发送与原事实重算

[后置排液作用域](<../../src/application/tasks/valve-executor-scope.ts>)限定 PostClean/DispenseValve，并绑定当前任务版本及清洗节点。准备错误普通拒绝，同一实例可继续处理合法请求。取液阀、前置阀及定位入口保留原范围。

发送器浅继承原 ValveExecutor。预留同步成功后才发送 VALVE，原登记和终态刷盘后提交结算。私存与重放通过同一工厂重算完整候选，沿用原 valve 日志格式。

同步失败保留原发布状态。UNKNOWN 保留阀预留及已填充清洗液。正式恢复中断任务并保留在途及未决影响，旧成功结算拒绝。

## 验证入口

[候选测试](<../../tests/application/post-clean-dispense-valve.test.ts>)从实际取液结算及到期等待构造输入。测试核对独立后置配置、两实体替换及完整成功。内容、来源、期限、预算或位置失配均阻止准备，等价分数接受。错误输出、旧版本和稳定不足拒绝结算。

[发送及持久化测试](<../../tests/application/post-clean-dispense-valve-executor.test.ts>)通过[独立模拟夹具](<../../tests/fixtures/post-clean-dispense-valve.ts>)串联实际添加及后置流程。独立配置路径在初始化前固定 1900 μs 输出及 650 ms 稳定时长，实际发送后完整重放。

预留和结算分别篡改预算、来源、内容及下一阶段。私存及合法哈希重放均拒绝，任务、设备和库存保持原发布值。故障测试覆盖同步前零发送、两阶段同步失败和 UNKNOWN。正式恢复后核对旧结算拒绝。

后置排液候选及发送测试共 13 项。[后置双泵验证](<post-clean-parallel-pump.md#验证入口>)同时回归后置排液阀及取液流程。

[后置双泵](<post-clean-parallel-pump.md>)已承接 ParallelDispense。[循环交接](<post-clean-cycle.md>)已串联后续液路及末次抬针。[父动作收尾](<add-completion.md>)承接清洗 Done。
