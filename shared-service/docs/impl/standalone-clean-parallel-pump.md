# 独立清洗首次双泵

[独立上下文](<../../src/application/actions/standalone-clean-parallel-context.ts>)、[三实体预留与结算](<../../src/application/tasks/standalone-clean-parallel-transition.ts>)及[执行器](<../../src/application/tasks/standalone-clean-parallel-pump-executor.ts>)落实[首次双泵规格](<../spec/standalone-clean-parallel-pump.md>)。独立排液阀成功后发送同板 PAR，完整成功确认空针筒、结算 WATER 库存并进入 LiftAfter。

## 共用准备与独立父进度

独立上下文复核父身份、当前合法循环的 ParallelDispense 及空期限，将父进度的清洗字段交给[共用双泵上下文](<../../src/application/tasks/clean-parallel-context.ts>)。该上下文保留具体父类型，默认仍为 Add；createStandalone 选取 standalone_clean 参数，复用固定来源、实时库存、完整依赖、精确内容、阀输出、废液位及两泵行程检查。

独立预留直接设置父 pending_unit_id 与 inflight_unit，保持 ParallelDispense，下一阶段为 LiftAfter。两泵和针筒内容退为未知候选，WATER 仅增加本次名义量占用。两个成员继续使用原清洗排液及 WATER 传输影响，来源、标定及废液目的地分别绑定。

完整成功复用原三个事件检查和两泵投影。结算确认已知空针筒，精确扣减 WATER 并释放本次占用，保留其他占用。来源独立时清洗库存保持原值；来源相同时合并依赖，针筒排液不再扣清洗液。刷新两泵及库存依赖，预算和循环保持原值。

## 执行、私存和恢复

[静态双泵工厂](<../../src/application/tasks/clean-parallel-reservation.ts>)按完整 ActionType 表选择独立预留或原 Add 阶段工厂。[共用执行器](<../../src/application/tasks/clean-parallel-pump-executor.ts>)默认 Add，独立子类绑定 Clean 并覆盖身份、预留和准备错误分类。普通前提拒绝后，同一实例可继续使用。

[私存匹配器](<../../src/infrastructure/persistence/business-clean-parallel-matching.ts>)通过相同工厂从当前实体或原 parallel_before 重建候选。预留和结算均完整比较三实体、原事实和两个结算键。原 clean_parallel_pump 日志格式保持有效。

预留刷盘前零发送，结算刷盘前继续读取预留。缺成员、UNKNOWN 及同步失败保留 WATER 占用与原在途。正式恢复中断任务并保留未知两泵、未知内容及 WATER 未决影响；来源独立时清洗库存保持原值，旧成功结算拒绝。

## 验证入口

[运行夹具](<../../tests/fixtures/standalone-clean-parallel-pump.ts>)在初始化前固定独立参数、来源绑定及其他 1/3 nl 占用，准备真实 WATER 参考。实际模拟 Pico 串联定位、取液、原期限等待和排液阀，再进入双泵。

[主要测试](<../../tests/application/standalone-clean-parallel-pump.test.ts>)核对单条 PAR：针筒 -40000 脉冲、速度原始值 1431，WATER 9000 脉冲、速度原始值 1543。WATER 本次名义量为 157500 nl，按精确分数比较；成功后保留其他 1/3 nl 占用。

测试覆盖共享及独立来源、三个原观测、空针筒、完整重放、准备拒绝后续用、两阶段篡改拒绝、同步门禁及失败、缺成员、UNKNOWN，以及恢复后旧结算拒绝。

当前关键验证通过独立双泵 10 项、前置双泵候选 10 项、前置三实体提交 14 项、前置双泵发送 18 项、后置双泵候选 6 项、后置双泵发送 10 项和独立排液阀 8 项，合计 76 项。类型检查、构建及 129 份 Schema 生成通过。lint 为 0 条错误、132 条复杂度警告，与本轮基线相同。只读静态审查未发现确定缺陷或关键覆盖缺口。

[循环交接](<standalone-clean-cycle.md>)已接通非末次 LiftAfter 与下一次 IntakeValve，双泵支持各次合法循环。[连续驱动](<standalone-clean-driver.md>)组织各次双泵与末次抬针，[正式运行时](<runtime-clean-service.md>)通过应用服务完成父收尾。
