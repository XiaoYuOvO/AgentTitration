# 添加后置清洗连续驱动

[PostCleanDriver](<../../src/application/tasks/post-clean-driver.ts>)按[驱动规格](<../spec/liquid-path-and-cleaning.md>)串联正次数后置清洗。驱动从 PostClean/Inspect 执行至清洗 Done。父添加由[父动作收尾](<add-completion.md>)单独提交。

## 固定上下文与阶段

[执行契约](<../../src/application/tasks/post-clean-driver-execution.ts>)按原名导出共用类型和枚举。[后置范围](<../../src/application/tasks/post-clean-driver-scope.ts>)复用[清洗共用核心](<clean-driver-core.md>)，固定装配原执行器。核心保存忙碌、阻塞及原期限等待状态。

[专用上下文](<../../src/application/tasks/post-clean-driver-context.ts>)复用固定任务定义。完整 CleanStage 读取器表选择原领域入口，核对当前任务和设备。Done 使用 AddCompletionContext 检查末次清洗及安全现场。

[后置阶段模块](<../../src/application/tasks/post-clean-driver-stages.ts>)向共用工厂固定传入 LiftAfter 子类。完整表覆盖 11 个阶段。循环提交保留在后置模块，原执行器继续负责设备单元及库存结算。

定位决策按命令、纯推进及暂停分派。DeviceNotReady 且原查询上下文允许时，驱动使用最近定位关联发起查询。其他暂停保留原码并阻塞。

## 原期限与继续调用

未到 deadline_at 时，驱动返回 Waiting。返回包含当前任务、原期限和剩余毫秒数。提前再次调用保持原期限，发送次数及日志新增数均为 0。

调用方到期后使用当前任务版本再次调用。驱动从 Settle 继续，原等待执行器复核期限和完整依赖。同一实例跨等待保留固定定义、存储代次和通信代次。代次变化使实例阻塞。

新实例也可从持久化的 Settle 继续。存储恢复后的任务状态及设备前提仍由原上下文检查。

## 循环及末次抬针

非末次 LiftAfter 使用原 preparePostCleanCycleCommit。提交只更新任务至下一 IntakeValve，保持废液位深度。循环提交失败时，驱动保留 LiftAfter 并阻塞。

末次 LiftAfter 使用原后置抬针执行器。Done 再次核对父收尾前提，返回当前任务和末次定位关联。预算、已送量及清洗节点保持原值。

UNKNOWN 和未刷盘成功结算保留原预留。故障阻塞后，实例返回 DriverBlocked。运行期间每步复核普通授权及通信代次。

## 验证入口

[连续驱动测试](<../../tests/application/post-clean-driver.test.ts>)使用独立 Worker。主流程分别验证共用来源和独立来源，完成 2 次清洗后提交父动作收尾。完整日志重放核对任务、设备和库存。

主流程核对原期限、提前调用及 Settle 新实例继续。2 次循环只定位废液位 1 次，期间保持下针，末次抬针 1 次。每次双泵保存 2 个成员及 1 个组的原观测。

关键拒绝覆盖任务版本、节点身份和预算。同步门禁核对私存可见性、忙碌拒绝及输入隔离。持久化故障覆盖查询、取液阀预留、取液结算、双泵结算、循环交接和末次抬针预留。代次变化及 UNKNOWN 另有覆盖。

共用核心验证首轮通过 9 个文件、118 项测试。后置驱动原 13 项连续测试全部通过，原多循环、等待及故障行为保持原值。

类型检查、构建及 121 份 Schema 生成通过。lint 为 0 条错误、116 条复杂度警告，警告总数保持原值。独立静态审查未发现确定缺陷。
