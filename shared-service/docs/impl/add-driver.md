# 完整添加驱动

[AddDriver](<../../src/application/tasks/add-driver.ts>)按[添加驱动规格](<../spec/action-add.md>)串联完整添加。原检查、清洗和取排液驱动负责各自领域阶段，父驱动组织交接及父完成。

## 请求、上下文和阶段

[执行契约](<../../src/application/tasks/add-execution.ts>)定义有限状态及失败联合。请求绑定任务版本、添加动作和父节点。结果区分完成、原期限等待、已保存暂停及拒绝或阻塞。

[父上下文](<../../src/application/tasks/add-driver-context.ts>)保存固定定义及当前任务、设备。运行状态与父身份在读回时复核。初始接受空进度、Inspect 或清洗 Settle。

[父阶段表](<../../src/application/tasks/add-driver-stages.ts>)固定覆盖 8 个 AddStage。Inspect 原子启动并保存检查结果。PreClean 完成后通过原纯推进交给 Source。Source 至 Dispense 复用原取液、目标准备及排液驱动。

Source 按剩余量及当前容量、库存选取本批。原批次收尾在尚有用量时返回 Source，已送满后才发布 PostClean。累计预算、批次下标及后续失败的保留规则见[多批次说明](<add-multiple-batches.md>)。

PostClean 按需调用原多循环驱动。原父完成提交返回任务及刷盘回执。后续动作存在时，任务保持 Running 并交接下标，本次驱动结束。

## 运行装配和刷盘

[运行装配](<../../src/application/tasks/add-driver-runtime.ts>)固定构造前后清洗、来源取液和目标排液驱动。生命周期提交后，装配核对回执代次及任务、设备与候选逐值一致。

子驱动返回后，当前任务须与返回任务逐值相同。成功须推进任务存储版本。子驱动继续核对内部版本增量和库存结算，父推进另检查任务两个版本加 1、设备保持原值。

## 等待、暂停和故障

清洗未到原期限时返回 Waiting。提前调用保持原期限、实体及日志。到期调用使用当前任务版本，同一实例保留原固定定义和两种代次。

检查暂停返回已刷盘 Paused。普通暂停和锁定暂停沿用原原因与权限。暂停不发送设备命令，预算及物理状态保持原值。

UNKNOWN 或未刷盘结算保留原预留，父驱动停止后续阶段。存储或通信代次变化同样阻塞。阻塞实例后续返回 DriverBlocked。

## 验证入口

[主流程测试](<../../tests/application/add-driver.test.ts>)使用[独立 Worker 夹具](<../../tests/fixtures/add-driver.ts>)。用例分别覆盖跳过前清洗、零后清洗及前清洗加 2 次后清洗。另一用例验证后续等待动作交接。测试核对预算、库存和空针筒，完整重放核对全部实体。

原期限提前调用验证零新增日志和零发送。故障覆盖检查、目标准备和父完成写入失败。UNKNOWN 来源取液保留预留并阻止目标排液。暂停、入口拒绝、库存不足及跨等待代次另有覆盖。

[心跳夹具](<../../tests/fixtures/add-driver-heartbeat.ts>)每 500 ms 发送原 PING。提前等待断言前暂停心跳，并等待在途 PING 结束。关闭夹具时清除计时器，登记失败保留票据及当前授权诊断。

当前主流程共 17 项测试通过。多批次、服务及原私存路径的完整结果见[多批次验证](<add-multiple-batches.md#验证结果>)。
