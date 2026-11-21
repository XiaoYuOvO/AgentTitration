# 添加前置清洗连续驱动

[PreCleanDriver](<../../src/application/tasks/pre-clean-driver.ts>)按[前置规格](<../spec/liquid-path-and-cleaning.md>)完成固定全部清洗循环。驱动从 PreClean/Inspect 执行至清洗 Done，再由原父推进交给来源取液。

## 上下文和执行器

[前置上下文](<../../src/application/tasks/pre-clean-driver-context.ts>)通过固定定义读取当前任务和设备。完整 CleanStage 表分别选择定位、一般清洗阶段和 Done 读取器。

入口限定 Inspect 或持久化 Settle，循环次数匹配固定配置，下标处于有效范围。初始 Inspect 仅接受下标 0；Done 读取器要求最后一次循环，并由原 CleanPositionContext 返回父推进的 Advance 决策。空针筒、安全高度及两泵依据沿用原门禁。

[前置范围](<../../src/application/tasks/pre-clean-driver-scope.ts>)固定装配原定位、查询及阀泵执行器。两个阀阶段复用原 CleanValveExecutor，末次抬针复用 CleanPositionExecutor。

[前置阶段表](<../../src/application/tasks/pre-clean-driver-stages.ts>)在非末次 LiftAfter 提交[循环交接](<pre-clean-cycle.md>)，任务增量为 1、设备增量为 0。末次复用原定位执行器。阶段循环、版本核对及期限等待由[共用核心](<clean-driver-core.md>)执行。[前置执行契约](<../../src/application/tasks/pre-clean-driver-execution.ts>)按前置名称导出共用类型和枚举。

## 等待及父交接

Waiting 返回当前任务、原期限和剩余毫秒数。提前调用保持零写入和零发送。到期后以当前任务版本继续，支持原实例或从持久化 Settle 建立的新实例。

Done 返回 Succeeded 及末次位置关联。父添加仍为 PreClean，预算和已送量保持原值。原 CleanPositionExecutor.advance 只发布 Source，清空清洗进度，设备发送数为 0。

Source 随后通过原 prepareAddIntakeCommit 选择药品来源及首次取液量。AddIntakeDriver 连续执行来源取液至安全抬针，清洗和药品库存分别结算。

## 验证入口

[连续驱动测试](<../../tests/application/pre-clean-driver.test.ts>)通过独立 Worker 验证共用来源和独立来源。主流程包含单循环清洗、原期限等待、父推进和来源取液。完整重放核对任务、设备及全部库存。

提前调用检查原期限、实体和日志保持原值。独立来源用例从 Settle 建立新实例后继续。单次双泵保存 2 个成员及 1 个组的原观测。

关键拒绝覆盖旧任务版本、错误清洗节点及与固定配置失配的循环次数。故障覆盖同步门禁、忙碌及请求隔离。取液结算、双泵结算或末次抬针预留失败时，驱动停止后续发送。代次变化和 UNKNOWN 另有覆盖。

原前置驱动 10 项测试通过，覆盖单循环、独立来源、等待及故障。完整添加另验证三次前清洗，服务入口验证两次前清洗。当前关键验证、Schema 和质量检查结果见[前置多循环](<pre-clean-cycle.md#验证结果>)。
