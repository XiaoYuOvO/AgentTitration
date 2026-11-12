# 添加首次目标排液阀

[排液阀上下文](<../../src/application/actions/add-dispense-valve-context.ts>)按[目标排液阀规格](<../spec/add-dispense-valve.md>)承接 Target/valve。完整成功后父阶段为 Dispense，传输进入 pump。[目标排液泵](<add-dispense-pump.md>)承接实际排液。

## 当前药品及目标位置

上下文复用[共用目标上下文](<../../src/application/actions/add-target-context.ts>)。固定定义复核当前批次、目标管、来源及标定。唯一预算保持 reserved_steps 等于本批量，used_steps 等于累计已送量。针筒药品来源和精确体积须匹配本批。

目标上下文保存冻结的当前任务与设备。完整依赖须匹配当前设备，药品库存版本沿用取液结算依据。定位类浅继承共用上下文，继续限定 Lift、Move 和 Lower。

阀阶段要求设备同步、空闲及运动许可有效。XYZ 须已参考并停止在固定目标管坐标和布局深度。VALVE 能力及版本须有效。命令使用 transfer_valve.dispense_us 和 settle_ms，取排液输出须不同。

## 两实体预留与结算

[目标阀预留](<../../src/application/tasks/add-dispense-valve-transition.ts>)使用原 ValveUnit。单元绑定目标传输子节点。预留设置两级在途和 inflight_unit，保持 Target/valve。阀输出和整体液路退为未知候选，药品内容保持原值。

单元下一进度为 Dispense/pump，父 node_index 增加 1。成功结算复核当前两实体、原派发绑定及匹配命令的完整终态。原液路基值恢复针筒内容和来源依据，阀输出及版本采用原终态。

结算清空两级在途，并刷新完整依赖。预算、选量、确认量、药品内容和库存保持原值。

## 工厂、发送与恢复

[静态阀工厂](<../../src/application/tasks/valve-reservation.ts>)为 Target 装配目标排液阀类。来源及清洗保持原具体类。私存和重放通过该工厂重算完整候选，日志沿用原 valve 操作及两实体格式。

[目标排液阀执行器](<../../src/application/tasks/add-dispense-valve-executor.ts>)浅继承 ValveExecutor。独立范围限定当前 Target、任务版本、动作身份及目标传输节点。预留刷盘后发送原 VALVE，原登记及终态持久化后再发布结算。

UNKNOWN 或结算同步失败保留两级预留及已预留预算。执行器阻止继续发送。正式恢复中断任务，旧阀候选不能推进恢复后的实体。

## 验证入口

[候选测试](<../../tests/application/add-dispense-valve.test.ts>)核对固定排液参数、目标位置和完整药品内容。预算失配、错误阶段及配置缺失拒绝预留。错误输出、旧阀版本、稳定时长不足和 UNKNOWN 拒绝结算。可修改的输入副本用于核对候选隔离。

[发送及持久化测试](<../../tests/application/add-dispense-valve-executor.test.ts>)通过[独立模拟夹具](<../../tests/fixtures/add-dispense-valve.ts>)串联原流程直至目标下针，再执行排液阀。完整重放核对 Dispense/pump、药品内容、库存和预算占用。

两阶段分别伪造预算、来源库存版本或下一阶段。测试先确认修改成功且草稿符合 Schema，再验证私存及合法哈希重放拒绝。每次篡改检查前发送 PING，保持独立 Worker 的原保活窗口。各阶段保存当时日志前缀，在设备发送结束后重放。

故障用例覆盖同步前零发送、结算同步失败和 UNKNOWN 保留预留。恢复用例保存真实目标阀预留、登记和成功终态，截留结算。正式恢复保留两级在途和预算，将原操作列为未决影响。恢复后的写入器拒绝原成功结算。来源和清洗入口在目标阶段拒绝发送。

第 3 轮通过 6 个文件、47 项测试，其中新增 12 项。回归覆盖原添加取液阀、清洗阀和加水阀入口。类型检查、构建及 115 份 Schema 生成通过。lint 为 0 条错误、106 条复杂度警告。共用目标上下文另通过原定位 16 项兼容测试。
