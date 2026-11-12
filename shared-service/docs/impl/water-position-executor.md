# 加水定位单元执行器

[WaterPositionExecutor](<../../src/application/tasks/water-position-executor.ts>)已接入单次 MXY/MZ 的预留、派发与成功结算。执行顺序遵守[定位执行器规格](<../spec/water-position-executor.md>)。[完整加水驱动](<water-driver.md>)已串联定位、阀和取排液，正式受理见[运行会话](<runtime-water-service.md>)。

## 执行与发布

[请求与结果类型](<../../src/application/tasks/water-position-execution.ts>)使用闭合状态和错误码。加水入口继承[共同执行核心](<../../src/application/tasks/position-executor.ts>)，[固定动作范围](<../../src/application/tasks/position-executor-scope.ts>)绑定任务版本、动作及取排液子节点。[振荡入口](<shake-position-executor.md>)通过独立范围复用同一核心，使用父动作节点。执行器在入口复制并冻结请求，构造时另复制固定快照引用。

执行器按以下顺序推进：

1. 读取已发布任务和设备，核对任务版本及动作身份。
2. 调用[定位构造器](<../../src/application/tasks/water-position-transition.ts>)准备不透明预留。
3. 提交两实体预留，等待刷盘回执。
4. 复核存储授权、通信代次和完整预留替换值。
5. 建立本操作的观察订阅，再提交原单元。
6. 保存登记，等待原终态并保存观测。
7. 核对原 ticket 和观测结果，构造成功结算。
8. 提交两实体结算，核对回执及当前授权后返回成功。

[唯一发送器](<../../src/infrastructure/device/at1-device-port.ts>)负责实际发送前的意图刷盘。执行器固定任务、动作、单元和操作关联，Pico 编号由设备端口分配。[私存匹配](<../../src/infrastructure/persistence/business-position-matching.ts>)从原基值与真实事实重算替换值，保持严格因果顺序。

成功只推进本次定位子阶段。预算、库存和整个液路保持原值。[新鲜查询执行器](<water-position-query.md>)提供后续平台、Z 查询及依赖刷新。[零位移入口](<water-position-advance.md>)通过同一执行器的 advance 提交任务。

## 故障与诊断

status 返回 active、blocked 和原阻塞代码。忙碌请求直接拒绝；实例阻塞后，后续请求保持阻塞。结束时解除本次订阅，设备端口由装配层管理。

预留尚未刷盘时，执行器不会派发。通信或存储代次变化后，执行器保留原在途状态。UNKNOWN 和结算同步失败也保留两实体预留。

登记写入失败后，执行器继续等待原终态并尝试保存观测。[事实策略](<../../src/infrastructure/device/journal-device-policy.ts>)保留未持久化证据。查询 writer 的故障状态与策略缓冲数量，可区分存储故障和事实失配。

诊断使用以下入口：

- 核对是否派发：按操作 UUID 查询预留、send_intent 和登记事实。
- 核对阻塞原因：读取执行器的原阻塞代码及写入器状态。
- 核对结算依据：按单元 UUID 关联原登记、已保存终态及成功结算。

## 验证入口

[执行器测试](<../../tests/application/water-position-executor.test.ts>)共 13 项。真实模拟 Pico Worker 通过 Native DevicePort 执行 MXY/MZ，JournalDevicePolicy 将事实写入内存日志。完整重放后的任务和设备与已发布值相同。

故障测试覆盖预留同步失败、登记同步失败及结算同步失败。授权代次变化和两处通信代次变化均核对门禁。通信失步后，测试直接从原预留日志核对完整两实体替换值，并检查后续执行仍阻塞。

[共用夹具](<../../tests/fixtures/water-position-store.ts>)保存初始化、任务受理和加水阶段起点，供执行器及[定位提交测试](<../../tests/persistence/position-effect-commit.test.ts>)复用。

共同执行核心的定位 13 项、查询 10 项和零位移 15 项回归通过，共 3 个文件、38 项测试。类型检查与构建通过。lint 为 0 条错误、94 条复杂度警告。
