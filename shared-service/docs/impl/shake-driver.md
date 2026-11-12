# 振荡循环与原期限续跑

[ShakeDriver](<../../src/application/tasks/shake-driver.ts>)按[循环驱动规格](<../spec/shake-driver.md>)串联原[半程执行器](<shake-position-executor.md>)，完成固定次数往返。驱动只调度已有预留、事实、结算和停留推进，返回的 Done 任务仍为 Running。

## 上下文与阶段

[执行契约](<../../src/application/tasks/shake-driver-execution.ts>)定义独立闭合状态、错误及请求。[专用上下文](<../../src/application/tasks/shake-driver-context.ts>)复用固定任务定义，检查当前任务、父身份、运行前提、阶段与 completed、循环数、固定起点和期限。完整身份核对由独立函数维护，设备另复制冻结。

[阶段表](<../../src/application/tasks/shake-driver-stages.ts>)在装配时固定创建。Inspect、Outward、Return 调用 execute；Dwell 提前返回原期限，到期调用 advance；Done 只读回结果。半程成功须增加任务/设备版本各 2，停留推进只增加任务版本 1；等待与完成不增加版本。

## 续跑与阻塞

等待后保留原固定定义、任务动作身份、存储代次及通信代次。提前调用不写日志、不派发、不改变期限。到期按当前任务版本继续，也可用新实例从当前持久化 Dwell 开始；interrupted、暂停或有在途单元的任务被入口拒绝。

每次阶段前重查授权和通信，每次成功后读回任务及设备并核对版本增量。初始版本或身份错误普通拒绝；已受理后的失败保留原有限错误并阻塞实例。UNKNOWN 沿原执行器保留在途预留，后续驱动调用不重发。

## 验证

第 3 轮通过 3 个文件、18 项：[循环驱动](<../../tests/application/shake-driver.test.ts>)8 项、[原正式发送链](<../../tests/application/shake-position-executor.test.ts>)4 项、[原持久化](<../../tests/persistence/shake-position.test.ts>)6 项。类型检查、构建及 127 份 Schema 生成通过；lint 为 0 条错误、122 条复杂度警告，比基线增加 1 条。独立只读审查未发现当前主流程确定缺陷或关键覆盖缺口。

[共享运行夹具](<../../tests/fixtures/shake-runtime.ts>)从原发送测试提取，保持显式 SYNC、RACK 参考、SYSTEM、ARM 及同代次初始化。新用例通过实际 Pico Worker 验证连续多循环、零停留一次完成、原期限与提前调用零写入、新实例续跑、并发与请求隔离、UNKNOWN/预留失败，以及等待后存储或通信代次变化。完整重放与已发布任务、设备一致，库存和液路保持原值。

## 后续接入

循环调度与等待续跑已接通。[父完成提交](<shake-completion.md>)已实现动作结果、任务成功及后续动作交接；循环后的自动调用、正式受理和服务装配继续接入。正式服务仍支持原 4 类计划，M1-G2 保持未完成。
