# 完整振荡驱动与原期限续跑

[ShakeDriver](<../../src/application/tasks/shake-driver.ts>)按[驱动规格](<../spec/action-uv-and-shake.md>)串联原[半程执行器](<shake-position-executor.md>)及[父完成提交](<shake-completion.md>)，完成固定次数往返并发布动作结果。末动作结束任务，后续动作交接当前下标与空进度；成功结果包含完成回执。

## 上下文与阶段

[执行契约](<../../src/application/tasks/shake-driver-execution.ts>)定义独立闭合状态、错误及请求。[专用上下文](<../../src/application/tasks/shake-driver-context.ts>)复用固定任务定义，对 Accepted 空进度通过[原子启动候选](<shake-start.md>)准备首次预留，再检查当前任务、父身份、运行前提、阶段与 completed、循环数、固定起点和期限。完整身份核对由独立函数维护，设备另复制冻结。

[阶段表](<../../src/application/tasks/shake-driver-stages.ts>)在装配时固定创建。Inspect、Outward、Return 调用 execute；Dwell 提前返回原期限，到期调用 advance；Done 交给驱动提交父完成。半程成功须增加任务/设备版本各 2，停留推进只增加任务版本 1，等待保持版本。父完成沿用原单任务替换规则。

## 续跑与阻塞

等待后保留原固定定义、任务动作身份、存储代次及通信代次。提前调用不写日志、不派发、不改变期限。到期按当前任务版本继续，也可用新实例从当前持久化 Dwell 开始；interrupted、暂停或有在途单元的任务被入口拒绝。

每次阶段前重查授权和通信，每次成功后读回任务及设备并核对版本增量。初始版本或身份错误普通拒绝；已受理后的失败保留原有限错误并阻塞实例。UNKNOWN 沿原执行器保留在途预留，后续驱动调用不重发。

## 父完成与回执

驱动再次读回 Done 现场后，为[纯父完成入口](<../../src/application/tasks/shake-completion.ts>)分配独立提交、操作及完成事件身份。私存成功回程核对和同步发布沿用原写入器。完成只接受 Durable 或 AlreadyCommitted，并复核原存储及通信代次、回执代次、完整任务替换值和此前设备快照。

成功后清空续跑绑定和期限，返回已发布任务及完成回执。父完成构造、写入或读回失败保留有限错误并阻塞实例；写入同步失败时查询仍为 Done/Running。新实例可从原 Done/Running 直接完成，发送次数保持原值。

## 验证

自动父完成第 1 轮通过 3 个文件、22 项：[完整振荡驱动](<../../tests/application/shake-driver.test.ts>)12 项、[父完成持久化](<../../tests/persistence/shake-completion.test.ts>)6 项、[原正式发送链](<../../tests/application/shake-position-executor.test.ts>)4 项。类型检查、构建及 129 份 Schema 生成通过；lint 为 0 条错误、125 条复杂度警告，本轮未增加。独立只读审查未发现当前主流程确定缺陷或关键覆盖缺口。

[共享运行夹具](<../../tests/fixtures/shake-runtime.ts>)保持显式 SYNC、RACK 参考、SYSTEM、ARM 及同代次初始化。实际 Pico Worker 用例覆盖连续多循环、零停留自动父完成、后续动作交接、回执与实际事件身份、新实例从 Done 仅提交完成、同步前旧值可见与失败保留，以及原期限续跑、并发、UNKNOWN 和代次阻断。完整重放与已发布任务、设备一致，库存和液路保持原值。纯父完成测试通过夹具的 finishShakeMotion 独立准备物理现场。

## 后续接入

完整往返、原期限续跑与自动父完成已接通，[单振荡服务](<service-shake.md>)通过显式工厂执行本驱动。[正式运行会话](<runtime-shake-service.md>)已接通 RACK 准备及 CLI/MCP，M1-G2 其余验收继续进行。
