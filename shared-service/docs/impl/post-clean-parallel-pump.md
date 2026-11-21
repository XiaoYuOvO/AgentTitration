# 添加后置清洗首次双泵

[后置双泵发送器](<../../src/application/tasks/post-clean-parallel-pump-executor.ts>)按[后置双泵规格](<../spec/liquid-path-and-cleaning.md>)承接排液阀。完整成功后确认空针筒，结算 WATER 库存并进入 PostClean/lift_after。已送量和已用添加预算保持原值。

## 独立后置上下文

[PostCleanContext](<../../src/application/actions/post-clean-position.ts>)增加 createParallel，限定 ParallelDispense 和空期限。入口共用已送全量、唯一预算及合法循环下标检查，固定清洗液来源须匹配原捕获依据。

[CleanParallelContext](<../../src/application/tasks/clean-parallel-context.ts>)保留前置 create，增加后置 createPost。两个入口选定各自固定策略后，共用精确内容、当前库存和设备前提检查。针筒排液须与取液等量反向，WATER 位移须为正。

后置命令使用 post_clean.syringe_dispense 和 water_dispense。阀输出使用同一策略的 dispense_us，两泵行程、速度和版本沿用原边界。XYZ 须保持在后置废液位和下针深度，WATER 参考及并行能力须已知有效。

## 原三实体与来源依赖

[双泵预留](<../../src/application/tasks/clean-parallel-transition.ts>)增加 createPost，共用原单元及三实体更新。两个成员保持 SYRINGE 排液和 WATER 输送顺序，分别绑定原来源、标定及废液目的地。

预留只为 WATER 本次用量增加库存占用。针筒清洗液已在取液时扣除，双泵阶段只计 WATER 新增量。共用来源合并为单一依赖，独立来源分别保存库存版本。

[原事实与投影](<../../src/application/tasks/clean-parallel-support.ts>)核对两个成员及组终态。完整成功投影两泵位置和停止依据，确认已知空针筒，WATER 库存精确扣减并释放本次占用。last_source 和 last_completed_action 保持原值。

成功清除两级在途并进入 LiftAfter，刷新两泵及来源依赖。共用来源使用结算后的库存版本，独立清洗液来源保留原版本。

## 工厂、发送及恢复

[静态双泵工厂](<../../src/application/tasks/clean-parallel-reservation.ts>)使用完整 AddStage 表，分别装配前置、后置和未支持类。[私存匹配器](<../../src/infrastructure/persistence/business-clean-parallel-matching.ts>)在预留及原基值结算时均调用该工厂。重放沿用原 clean_parallel_pump 格式及事实关联。

原执行器通过受控匹配和预留方法扩展。后置发送器浅继承，只接受 PostClean/ParallelDispense 的当前请求。预留同步后复核三实体、授权及通信代次，再发送单条 PAR。

原登记、两个独立成员及组终态分别保存。缺少成员、UNKNOWN 或结算失败时保留原预留和 WATER 占用。正式恢复中断任务并保留未知影响，独立清洗库存保持原值，旧成功结算拒绝。

## 验证入口

[候选测试](<../../tests/application/post-clean-parallel-pump.test.ts>)从取液、原期限等待和后置排液阀构造输入。后置针筒使用 -10000 脉冲及速度原始值 777，WATER 使用 7000 脉冲及速度原始值 888。针筒只排空已有 250000 nl，新增 WATER 用量为 122500 nl。

[发送及持久化测试](<../../tests/application/post-clean-parallel-pump-executor.test.ts>)通过[独立模拟夹具](<../../tests/fixtures/post-clean-parallel-pump.ts>)覆盖实际完整添加后的后置路径。独立配置路径在初始化前固定参数及来源绑定，通过真实参考命令准备 WATER。

共用及独立来源分别核对实际命令、精确库存和完整重放。两个阶段的预算、来源、库存、内容及下一阶段篡改均经私存和合法哈希重放拒绝。故障覆盖同步前零发送、两阶段同步失败、缺少成员及 UNKNOWN。独立来源恢复保留 WATER 占用和清洗库存，并拒绝旧结算。

关键验证通过 9 个文件、86 项测试，其中新增后置双泵测试 16 项。类型检查、构建及 117 份 Schema 生成通过。lint 为 0 条错误、113 条复杂度警告。

[循环交接](<post-clean-cycle.md>)已接入中间循环的后续取液，[后置末次抬针](<post-clean-lift-after.md>)已承接最后一次液路循环。[父动作收尾](<add-completion.md>)承接清洗 Done。
