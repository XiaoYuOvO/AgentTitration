# 滴加后置清洗首次双泵实现

本实现遵守[后置双泵规格](<../spec/dropwise-post-clean-parallel-pump.md>)。入口把已持清洗液排至固定后置废液位，同时由WATER冲洗，完整成功后交接LiftAfter。循环及最后一次抬针分别交给[循环交接](<dropwise-post-clean-cycle.md>)和[末次抬针与父完成](<dropwise-post-clean-lift-after.md>)，完整串联见[后置连续驱动](<dropwise-post-clean-driver.md>)，正式装配见[滴加运行会话](<runtime-dropwise-service.md>)。

## 当前捕获与转换

- [DropwisePostCleanContext](<../../src/application/actions/dropwise-post-clean-context.ts>)的createParallel只接受合法循环ParallelDispense和空期限，沿已送量与清洗液捕获复核最终份、预算及来源。
- [CleanParallelContext](<../../src/application/tasks/clean-parallel-context.ts>)的createDropwisePost固定post_clean参数，复用精确内容、废液深度、阀输出、两泵参考与能力、行程和库存核心。
- [DropwisePostCleanParallelReservation](<../../src/application/tasks/dropwise-post-clean-parallel-transition.ts>)预留任务、设备及WATER库存，保持药品预算和清洗液既有消费。两个成员及组终态完整匹配后投影已知空内容、结算WATER库存并进入LiftAfter。同源依赖合并为最新库存版本，独立清洗液库存保持。

## 执行、刷盘与恢复

[DropwisePostCleanParallelPumpExecutor](<../../src/application/tasks/dropwise-post-clean-parallel-pump-executor.ts>)浅继承原双泵执行器，匹配滴加父阶段、当前任务版本及清洗子节点，选择具体预留和错误映射。发送、登记、三个独立事实、刷盘和结算复用原生命周期。

[并行工厂](<../../src/application/tasks/clean-parallel-reservation.ts>)按ActionType和完整DropwiseStage表选择具体预留，只有PostClean支持。私存及合法哈希重放继续沿原匹配器重算预留、原基值及成功事实，日志格式和Schema保持。结算失败或缺事实时保留在途、未知内容和WATER占用；正式恢复保留候选及未决影响，拒绝旧结算。

## 关键验证

[纯夹具](<../../tests/fixtures/dropwise-post-clean-parallel-pump.ts>)从真实纯吸液、原期限到期和后置排液阀成功到达双泵，仅在未发布快照配置针筒-10000/777及WATER7000/888。精确清洗液250000nl只排空，新增WATER量122500nl。纯候选覆盖共用和独立来源、已有有理数占用、依赖合并、最终份预算与液路记录，以及主要拒绝路径。

运行夹具在最初任务播种前通过原生Reference准备WATER0、WATER和PAR能力，并固定共用或独立WATER来源及快照hash。针筒23经真实10份送至0，后置定位、两阀、吸液和等待均经原执行器到达。运行参数保持真实后置吸液200000步及WATER100000步，分别对应5000000nl和1750000nl。旧夹具默认入口保持原行为。

[运行测试](<../../tests/application/dropwise-post-clean-parallel-pump-executor.test.ts>)核对单条PAR、三个事实、精确空内容和库存，全日志重放使用Buffer.equals；故障和篡改沿真实刷盘、私存、重放及恢复路径验证。PAR预留前内容已知，预留后为Unknown及候选，正式恢复保留原OperationUnknown原因及候选。

两轮内8个文件共75项关键测试通过。新增纯候选7项、运行9项；回归滴加后置排液阀7项、后置吸液8项、添加后置双泵纯候选6项及执行10项、独立清洗双泵10项、原前置双泵执行18项。两阶段各5种篡改共10个候选均经私存和合法hash重放拒绝。首轮仅修正测试资源元组类型，第二轮完成全部运行验证，生产代码保持。

类型检查、构建及147份契约生成通过，lint为0错误、162条警告。生产和测试分别完成只读静态审查，未发现确定问题或关键缺失。
