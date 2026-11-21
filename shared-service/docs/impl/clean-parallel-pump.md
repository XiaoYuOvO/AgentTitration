# 前置清洗双泵候选

[CleanParallelReservation](<../../src/application/tasks/clean-parallel-transition.ts>)按[双泵规格](<../spec/liquid-path-and-cleaning.md>)构造同板 PAR。候选承接排液阀成功，完整成功后进入 lift_after。[私存与重放](<clean-parallel-pump-commit.md>)已接入，[双泵发送](<clean-parallel-pump-executor.md>)已串联同板 PAR 和三实体结算。

## 当前上下文与原语

[CleanParallelContext](<../../src/application/tasks/clean-parallel-context.ts>)的前置 create 复用 PreCleanContext 和共用清洗内容检查。[后置入口](<post-clean-parallel-pump.md>)通过 createPost 选择独立后置策略。选定策略后，两个入口共用废液位置、排液输出及原设备和来源依赖检查。两泵参考及停止依据须已知。

工厂固定构造两个 PMOVE 成员，顺序为 SYRINGE、WATER。各命令使用对应资源的方向、范围及版本。针筒成员使用当前阀版本，WATER 成员使用阀版本 0。

针筒成员按原清洗液记录 Dispense，WATER 成员按固定来源记录 Transfer。默认分别为排空已有 5 ml 和新增取用 1.75 ml。只有 WATER 增加库存占用，共用来源每循环合计扣减 6.75 ml。

新上下文捕获 WATER 资源与库存版本，保留原清洗来源依赖。共用来源按库存身份合并；独立来源分别保存来源、批次和库存版本。

## 三实体与原事实

预留同时更新任务、设备和 WATER 库存。两级在途设置同一单元身份，两泵及针筒内容保留旧值为未知候选。库存余额保持原值，只增加本次 WATER reserved。

[事实与投影函数](<../../src/application/tasks/clean-parallel-support.ts>)要求两个独立成员和组终态均完整成功。三个事件身份须不同，存储代次须相同。操作、实例、通信代次及 Pico 编号须对应原预留，独立成员须与组内成员完全一致。

成员请求、发送及板计数位移均须等于原命令。投影分别更新两泵位置、资源版本及停止依据，并确认针筒为已知空内容。来源、批次归空，原 last_source 和 last_completed_action 保持原值。

完整成功只扣减 WATER 名义量，并释放本次占用。其他占用按精确分数保持原值。任务清空两级在途并进入抬针，设备和来源依赖同步刷新；预算及目标累计添加量保持原值。

候选递归冻结，保存两个成员结算键及三个原事件。事实失配、成员未完整成功或当前三实体变化时，成功结算拒绝，原预留保持原值。

## 验证入口

[候选测试](<../../tests/application/clean-parallel-pump.test.ts>)通过[连续候选夹具](<../../tests/fixtures/clean-parallel-pump.ts>)串联取液、原期限等待和排液阀。测试覆盖固定命令、共用和独立来源、精确分数库存、资源方向及成功后的空针筒。

负向路径核对能力、参考、位置、阀输出、旧依赖和库存前提。事实路径核对成员缺失、下标、计数、组终态、回执代次和事件身份。三实体任一变化均须拒绝旧结算。

完整成功用例使用不同的非零板计数基值及资源版本。断言分别核对两个成员的位移、版本及事实依据。WATER 和 PAR 能力在夹具中分别复制，负向修改互不影响。

前置双泵候选共 10 项测试。[后置双泵验证](<post-clean-parallel-pump.md#验证入口>)同时回归原前置候选、持久化和发送流程，覆盖前后置参数独立及库存结算。
