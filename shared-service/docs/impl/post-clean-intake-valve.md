# 添加后置清洗首次取液阀

[后置取液阀发送器](<../../src/application/tasks/post-clean-intake-valve-executor.ts>)按[后置取液阀规格](<../spec/liquid-path-and-cleaning.md>)承接废液位下针。完整成功后进入 PostClean/aspirate，已送量、已用预算、空针筒及药品库存保持原值。

## 独立参数与完整依赖

[清洗阀上下文](<../../src/application/actions/clean-valve-context.ts>)增加 createPost。入口通过 PostCleanContext.createIntake 复核首次已送满批次、唯一预算和合法循环下标。第 1 次保留药品来源，后续保留循环交接捕获的清洗液来源。createPost 只接受 IntakeValve，[后置排液阀](<post-clean-dispense-valve.md>)使用独立入口。

后置输出取 actions.post_clean.intake_us，稳定时长取同一策略的 valve_settle_ms。原前置 create 继续使用前置阶段表。显式入口选定参数及来源依赖后，共用空针筒、当前设备、阀版本和废液位检查。

后置依赖包含当前设备、平台、XYZ、针筒、阀和液路，并保留本次循环的来源。设备须同步、空闲、许可及阀能力有效。XYZ 须已参考并确认停止，位置等于固定后置废液位和下针深度。

## 原预留与成功结算

[清洗阀预留](<../../src/application/tasks/clean-valve-transition.ts>)增加 createPost，共用原单元和两实体候选。预留设置两级在途和 inflight_unit，阀输出及整体液路退为未知候选。针筒内容、预算和库存保持原值。

完整成功使用原阀前基值和已刷盘终态。输出、递增版本及稳定时长须匹配命令。成功结算恢复液路，清除在途，刷新完整来源依赖并进入 Aspirate。父阶段保持 PostClean，本次捕获的来源身份保持原值。

## 工厂、发送和恢复

[静态阀工厂](<../../src/application/tasks/valve-reservation.ts>)在 PostClean 装配完整 CleanStage 表。取液阀与排液阀分别使用具体工厂类。私存及重放都通过该工厂重算预留和结算，原 valve 操作及 Schema 保持原格式。

[独立发送作用域](<../../src/application/tasks/valve-executor-scope.ts>)限定 PostClean/IntakeValve，绑定任务版本、动作身份和清洗节点。零次清洗、错误阶段及旧请求普通拒绝。前置阀和后置定位入口拒绝该阀请求。

发送器浅继承原 ValveExecutor。预留同步后复核当前实体、许可和通信代次，再发送 VALVE。原登记和终态刷盘后提交结算。UNKNOWN 或同步失败保留原预留和已用预算。正式恢复中断任务并保留在途影响，旧成功结算拒绝。

## 验证入口

[候选测试](<../../tests/application/post-clean-intake-valve.test.ts>)通过真实下针候选构造后置阀输入。后置输出和稳定时长区别于前置及普通取液配置。测试核对两级预留、完整成功、预算及来源原值。阶段、次数、预算、来源和物理前提失配均阻止准备。全量和唯一预算反例先确认任务符合 Schema，再检查领域拒绝。错误输出、版本、稳定时长或 UNKNOWN 阻止结算。

[发送及持久化测试](<../../tests/application/post-clean-intake-valve-executor.test.ts>)通过[独立模拟夹具](<../../tests/fixtures/post-clean-intake-valve.ts>)串联添加排液、批次收尾、后置定位和取液阀。测试核对实际输出、Aspirate 及完整重放。错误阶段拒绝后，同一实例仍能执行合法切阀。

预留与结算分别篡改预算、来源或下一清洗阶段。测试确认修改成功且草稿符合 Schema，再核对私存和合法哈希重放拒绝。同步前零发送、两阶段同步失败、UNKNOWN 及恢复后旧成功结算另有覆盖。

取液阀候选与发送测试共 13 项。[后置排液阀验证](<post-clean-dispense-valve.md#验证入口>)同时回归完整后置取液、等待及原前置阀流程。

[后置取液与原期限等待](<post-clean-intake-pump.md>)已承接 Aspirate，[后置排液阀](<post-clean-dispense-valve.md>)已承接到期等待。[循环交接](<post-clean-cycle.md>)已串联后续液路。[父动作收尾](<add-completion.md>)承接末次抬针后的清洗 Done。
