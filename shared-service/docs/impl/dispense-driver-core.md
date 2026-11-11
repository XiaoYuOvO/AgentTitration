# 目标排液驱动共用核心

[DispenseDriver](<../../src/application/tasks/dispense-driver.ts>)按[共用核心规格](<../spec/dispense-driver-core.md>)组织目标排液阶段。加水使用固定范围装配原上下文及执行器。[添加目标排液](<add-dispense-driver.md>)通过专用范围接入同一循环。

## 固定装配与受控上下文

[共用接口](<../../src/application/tasks/dispense-driver-scope.ts>)按 PositionAction 保留请求身份。DispenseContext 提供固定定义、当前实体和传输进度，并负责位置决策、查询资格与完成核对。DispenseDriverScope 固定提供初始捕获、阶段读回和执行器装配。

[加水入口](<../../src/application/tasks/water-dispense-driver.ts>)浅继承共用核心。WaterDispenseScope 继续装配原定位、查询、阀和泵执行器。4 个定位阶段通过静态表绑定同一定位实例。调用方继续使用原构造参数、execute 和 status。

## 阶段循环

核心保留原请求复制、快照引用复制及忙碌门禁。[阶段处理器](<../../src/application/tasks/water-dispense-stages.ts>)继续分派全部 7 个 TransferStage，3 类位置决策使用原静态表。处理器通过执行器方法子集调用原运动、推进、查询、阀和泵入口。

[加水上下文](<../../src/application/tasks/water-dispense-context.ts>)的 canQueryPosition 复用原 WaterPositionQueryContext.create。原 WaterPositionError 返回查询资格不成立，其他异常沿原阻塞路径传播。只有 DeviceNotReady、本次已有定位关联且资格成立时才查询。

子执行成功后，核心通过固定范围读回实体。任务存储版本、task_version 和设备版本须满足原增量。阀和泵清空定位关联，位置、推进和查询替换定位关联。Done 再次读回并核对完成条件，返回任务和最近定位关联。

初始失配仍返回普通拒绝。请求受理后的首次失败阻塞驱动，保留原错误和阶段，后续调用返回 driver_blocked。原执行器继续负责预留、事实和业务提交。

## 验证入口

本次复用原测试，测试断言保持原值。[加水排液驱动测试](<../../tests/application/water-dispense-driver.test.ts>)核对非零及零位移命令顺序、忙碌和请求隔离、同步失败及额外查询发布。[完整加水测试](<../../tests/application/water-driver.test.ts>)和[生命周期测试](<../../tests/persistence/water-lifecycle-commit.test.ts>)覆盖原父流程和完成记录。

添加回归覆盖目标定位、排液阀、排液泵、抬针和[父添加收尾](<../../tests/persistence/add-completion.test.ts>)。

第 2 轮关键验证通过 8 个文件、83 项测试。原测试断言保持原值。类型检查、构建及 119 份 Schema 生成通过。lint 为 0 条错误、116 条复杂度警告，警告总数保持原值。
