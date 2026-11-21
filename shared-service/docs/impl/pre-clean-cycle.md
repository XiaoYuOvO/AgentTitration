# 添加前置清洗的多循环交接

[前置循环候选](<../../src/application/tasks/pre-clean-cycle.ts>)按[前置规格](<../spec/liquid-path-and-cleaning.md>)执行固定全部循环。每次双泵成功后，非末次只发布下一轮 IntakeValve；最后一次才抬针并推进父添加到 Source。

## 上下文和来源

[PreCleanContext](<../../src/application/actions/pre-clean-context.ts>)接受固定次数内的循环下标，核对添加已送量、批次量及唯一预算。前清洗期间 used_steps 和 reserved_steps 均为 0。Inspect、Lift、Waste 和 Lower 仅接受首轮。

后续 IntakeValve 和 Aspirate 保留固定清洗液的来源、批次及版本捕获。原阀候选保存该来源，取液泵用当前库存版本重建依赖并比较，防止沿用旧库存。

[PreCleanCycleContext](<../../src/application/tasks/pre-clean-cycle-context.ts>)浅继承[共用循环现场](<clean-cycle-core.md>)。工厂捕获非末次 LiftAfter、空期限及完整清洗液和 WATER 来源，基类复核同步许可、双泵依赖、空针筒、停止依据、废液深度及当前清洗液库存。

## 单任务提交和私存

preparePreCleanCycleCommit 构造 ContinuePreClean 的闭合生命周期草稿。候选只增加循环下标、父节点序号、任务版本和进度序号，阶段改为 IntakeValve。清洗节点、总次数、零添加预算和已送量保持原值。下一轮依赖仅保留清洗液来源，WATER 在下一双泵阶段重新捕获。

草稿保存设备和清洗液库存的预期版本。设备、液路及库存保持原值，输入事实和结算键均为空。原生单元关联在纯进度交接时清理。

[生命周期校验](<../../src/infrastructure/persistence/add-lifecycle-validation.ts>)通过完整静态表保留具体草稿及记录类型。[私存匹配器](<../../src/infrastructure/persistence/business-add-lifecycle-matching.ts>)复核当前版本，并重算完整候选；重放复用同一入口。[生成脚本](<../../../scripts/generate.mjs>)输出新增草稿和记录 Schema。

## 连续驱动与服务

[前置阶段表](<../../src/application/tasks/pre-clean-driver-stages.ts>)在非末次 LiftAfter 提交循环候选，成功后返回任务增量 1、设备增量 0。期间保持废液深度，发送数为 0。末次复用原定位执行器；Done 和父推进只接受最后一次循环。

[完整添加驱动](<add-driver.md>)继续原期限等待和心跳保活。[服务添加](<service-add.md>)由固定快照执行前清洗次数。循环提交同步失败保留原 LiftAfter、已结算库存及零添加预算，阻止下一次取液。

## 验证入口

[循环候选测试](<../../tests/application/pre-clean-cycle.test.ts>)覆盖共用及独立来源、单任务替换、冻结、末次拒绝、空针筒与预算约束及旧库存拒绝。

[完整添加测试](<../../tests/application/add-driver.test.ts>)执行三次前清洗后完成添加，核对中间无重复 XYZ 定位、累计清洗库存、私存对循环下标、下一阶段及库存版本的篡改拒绝，以及全部实体重放。同步失败用例保留首轮 LiftAfter 和已结算清洗库存。[服务测试](<../../tests/application/service-add.test.ts>)执行两次前清洗，核对完成、预算、库存、去重、单次工厂及完整重放。

## 验证结果

第 3 轮完成关键验证。第 2 轮通过 8 个回归文件，第 3 轮通过修正夹具及补齐断言的 2 个文件，合计 10 个文件、106 项测试通过。候选 4 项、完整添加 19 项、服务 9 项；其余 74 项覆盖前置驱动、末次抬针、父推进、后置循环及清洗取液发送。

类型检查、构建及 123 份 Schema 生成通过。lint 为 0 条错误、117 条复杂度警告；较原基线增加 1 条 currentClean 警告。独立只读审查未发现确定缺陷或阻断主流程的关键覆盖缺口。
