# 单振荡服务受理与原期限继续

[服务动作驱动](<../../src/application/service-task-drivers.ts>)按[单振荡受理规格](<../spec/action-uv-and-shake.md>)装配具体 ShakeServiceTaskDriver。装配方显式提供 SingleShake 与 shake_factory 后，服务执行仅含 1 条 Shake 的计划，复用[完整振荡驱动](<shake-driver.md>)。

## 纯预检与后台执行

驱动先构造固定 Accepted 候选、动作及父节点身份，再调用原 createPositionReservation 检查首次 RACK 往程。候选复用[原子启动](<shake-start.md>)和完整运动前提，仅在内存中构造；预检不调用工厂、发布开始状态或发送命令。缺少工厂和前提不足在请求登记前拒绝。

[服务应用](<../../src/application/service-application.ts>)提供工厂选项，并通过 WaterPositionErrorCode 的完整静态表映射有限服务错误。默认支持范围保持全等待和单 UV。

受理同步成功后创建 1 个驱动实例。后台读回当前 task_version 执行；Waiting 按原 deadline_at 计算剩余时间，在串行边界外等待，再以最新版本继续原实例。固定任务及存储、通信代次仍由原驱动核对。

原协调器只在已发布任务终态后释放名额。拒绝、阻塞或异常保留任务及名额，查询报告 execution_blocked；请求查询和重复提交仍返回原 Accepted 结果，工厂不再次启动。

## 验证

第 1 轮通过 3 个文件、15 项：

- [单振荡服务](<../../tests/application/service-shake.test.ts>)6 项：真实 Pico 完成、原期限继续、等待中查询与去重、跨用途名额、终态释放及全部实体重放；受理同步前零工厂及零运动；默认能力、缺失工厂和 RACK 前提拒绝；首次预留失败与 UNKNOWN 保留。
- [Accepted 启动回归](<../../tests/application/shake-start.test.ts>)6 项：首个预留原子开始、完整完成、同步及篡改拒绝。
- [原服务协调器](<../../tests/application/service-application.test.ts>)3 项：等待受理、去重及门禁保持。

类型检查、构建及 129 份 Schema 生成通过；lint 为 0 条错误、127 条复杂度警告，比基线增加 1 条。独立只读审查未发现当前主流程确定缺陷或关键覆盖缺口。

[独立服务夹具](<../../tests/fixtures/service-shake.ts>)复用原凭据和周期 PING。[设备准备夹具](<../../tests/fixtures/water-position-runtime.ts>)以可选 rack_position 在 ARM 前建立 RACK 参考，初始化对应位置与板计数 0；设备初始化后不预建任务，其他默认准备路径保持。

## 运行边界

[正式振荡运行会话](<runtime-shake-service.md>)已装配 RACK 能力、参考与零步成功停止依据，并通过同一工厂接入 CLI/MCP。其余动作和 M1-G2 验收继续进行。
