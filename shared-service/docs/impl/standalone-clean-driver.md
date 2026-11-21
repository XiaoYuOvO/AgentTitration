# 独立清洗连续驱动

[StandaloneCleanDriver](<../../src/application/tasks/standalone-clean-driver.ts>)按[连续驱动规格](<../spec/liquid-path-and-cleaning.md>)装配独立清洗范围，复用[清洗共用驱动](<clean-driver-core.md>)，从 Inspect 连续执行全部液路循环，末次抬针后返回未完成 Done。

## 类型与上下文

共用请求、范围、执行器及阶段服务以 Add/Clean 关联类型，默认 Add，保留前、后置入口。父进度保留具体动作与 completed=false，clean 提供共用清洗视图。

[独立上下文](<../../src/application/tasks/standalone-clean-driver-context.ts>)复核固定任务定义、独立父身份、阶段及请求版本。[Accepted 启动](<standalone-clean-start.md>)用内存 Inspect 候选决策，首次纯推进同时发布 Running、开始时间和 Lift。首次定位阶段采用 StandaloneCleanPositionContext，末次抬针采用 StandaloneCleanLiftAfterContext。位置查询仍受原关联及资格限制。Done 使用 StandaloneCleanCompletionContext 复核物理前提及完整依赖。

## 固定阶段与循环

[范围装配](<../../src/application/tasks/standalone-clean-driver-scope.ts>)在构造时固定定位、查询、阀、泵和等待执行器，复用完整 CleanStage 表。各执行器继续负责自己的前提、预留、事实和结算。

[独立 LiftAfter 处理器](<../../src/application/tasks/standalone-clean-driver-stages.ts>)在非末次读取当前清洗液库存，提交原循环候选并核对刷盘及本次存储代次；任务加 1、设备不变，清空位置关联。末次交回共用位置处理器完成安全抬针。

原期限未到时零写入和零发送返回 Waiting；同一实例跨等待保留固定定义、存储代次和通信代次，新实例可从已发布 Settle 继续。每步按原增量检查任务和设备。失败阻塞后续阶段，保留原执行器故障码。

## 成功与父动作收尾

驱动成功返回未完成 Done、当前任务与末次位置关联。调用方使用[父收尾](<standalone-clean-completion.md>)保存完整结果、液路完成动作和任务成功或下一动作交接。[单 Clean 服务受理](<service-clean.md>)已装配该驱动和父收尾，[正式运行时](<runtime-clean-service.md>)已通过同一应用服务执行。

[连续测试](<../../tests/application/standalone-clean-driver.test.ts>)从实际 AT1 与独立模拟 Pico 的 Inspect 开始，完成两次循环及最终父收尾。验证共享和独立来源、精确库存、空针筒、安全高度、预算保留和完整重放；原期限重复等待无写入，新实例续用相同截止时间。

关键故障覆盖：

- 初始版本或节点失配在发送前拒绝；忙碌调用拒绝，原请求变更不影响本次执行。
- 等待后存储或通信代次变化阻塞；Schema 合法的新固定计划被拒绝，原定义仍可继续等待。
- 末次抬针发布 Done 后，读取到非零安全高度时阻塞，保留未完成父进度和原持久实体。
- 非末次循环刷盘失败及双泵 UNKNOWN 后停止后续阶段。

前、后置驱动与独立父收尾作为回归。
