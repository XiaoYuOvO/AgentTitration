# 取排液阶段驱动共用核心

[DispenseDriver](<../../src/application/tasks/dispense-driver.ts>)按[共用核心规格](<../spec/transfer-and-position.md>)组织取排液传输阶段。加水和[添加目标排液](<add-dispense-driver.md>)使用固定范围装配。[添加来源取液](<add-intake-driver.md>)复用同一循环，装配原来源定位和三实体取液入口。

## 固定装配与受控上下文

[共用接口](<../../src/application/tasks/dispense-driver-scope.ts>)按独立DispenseAction子集保留Water/Add/Dropwise请求身份，其他定位动作不自动进入取排液装配。[滴加来源驱动](<dropwise-intake-driver.md>)固定使用原滴加执行器。驱动、Scope、执行器集合和阶段服务采用同一子集约束。DispenseContext 提供固定定义、当前实体和传输进度，并负责位置决策、查询资格与完成核对。DispenseDriverScope 固定提供初始捕获、阶段读回和执行器装配。

[加水入口](<../../src/application/tasks/water-dispense-driver.ts>)浅继承共用核心。WaterDispenseScope 继续装配原定位、查询、阀和泵执行器。4 个定位阶段通过静态表绑定同一定位实例。调用方继续使用原构造参数、execute 和 status。

## 阶段循环

核心保留原请求复制、快照引用复制及忙碌门禁。[阶段处理器](<../../src/application/tasks/water-dispense-stages.ts>)继续分派全部 7 个 TransferStage，3 类位置决策使用原静态表。处理器通过执行器方法子集调用原运动、推进、查询、阀和泵入口。

[加水上下文](<../../src/application/tasks/water-dispense-context.ts>)的 canQueryPosition 复用原 WaterPositionQueryContext.create。原 WaterPositionError 返回查询资格不成立，其他异常沿原阻塞路径传播。只有 DeviceNotReady、本次已有定位关联且资格成立时才查询。

子执行成功后，核心通过固定范围读回实体。任务存储版本、task_version 和设备版本须满足原增量。取液泵的库存前提和数量由原执行器核对，任务和设备仍各增加 2。阀和泵清空定位关联，位置、推进和查询替换定位关联。Done 再次读回并核对完成条件，返回任务和最近定位关联。

初始失配仍返回普通拒绝。请求受理后的首次失败阻塞驱动，保留原错误和阶段，后续调用返回 driver_blocked。原执行器继续负责预留、事实和业务提交。

## 验证入口

[加水排液驱动测试](<../../tests/application/water-dispense-driver.test.ts>)核对非零及零位移命令顺序、忙碌和请求隔离、同步失败及额外查询发布。[完整加水测试](<../../tests/application/water-driver.test.ts>)和[生命周期测试](<../../tests/persistence/water-lifecycle-commit.test.ts>)覆盖父流程和完成记录。

[添加目标排液测试](<../../tests/application/add-dispense-driver.test.ts>)核对从目标准备到排液后安全抬针，再继续批次收尾。[来源取液测试](<../../tests/application/add-intake-driver.test.ts>)核对三实体取液、抬针、目标准备和连续排液，覆盖结算失败及 UNKNOWN 保留。

共用循环的验证命令及当前运行结果见[来源取液说明](<add-intake-driver.md>)。
