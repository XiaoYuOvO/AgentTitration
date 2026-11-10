# 加水取排液阀单元执行器

[WaterValveExecutor](<../../src/application/tasks/water-valve-executor.ts>)已接入单次 VALVE 的预留、派发与成功结算。执行顺序遵守[阀执行器规格](<../spec/water-valve-executor.md>)。取液成功进入 aspirate/pump，排液成功进入 dispense/pump。[完整加水驱动](<water-driver.md>)已组织阀及双泵执行。服务准入见[单加水受理](<service-water.md>)。

## 执行与发布

[请求与结果类型](<../../src/application/tasks/water-valve-execution.ts>)使用闭合状态和错误码。请求绑定任务版本、动作和取排液子节点。[共同阀核心](<../../src/application/tasks/valve-executor.ts>)复制并冻结请求，构造时复制固定快照引用。[固定加水范围](<../../src/application/tasks/valve-executor-scope.ts>)核对原取排液子节点，WaterValveExecutor 保留原入口。

共同核心按以下顺序推进：

1. 读取已发布任务和设备，核对任务版本与动作身份。
2. 通过[静态阀工厂](<../../src/application/tasks/valve-reservation.ts>)准备不透明预留。
3. 提交两实体预留，等待刷盘回执。
4. 复核授权、通信代次及完整预留替换值。
5. 建立本操作的观察订阅，派发原 VALVE 单元。
6. 保存登记，等待原终态并保存观测。
7. 核对 ticket 与观测，构造成功结算。
8. 提交两实体结算，核对回执及授权后返回成功。

[唯一发送器](<../../src/infrastructure/device/at1-device-port.ts>)在实际发送前保存意图。执行器固定任务、动作、单元和操作关联，并采用本次通信代次。Pico 编号由设备端口分配。[阀私存匹配器](<../../src/infrastructure/persistence/business-valve-matching.ts>)重算候选，核对原预留与事实链。

成功后，阀输出采用原终态依据。针筒内容、来源、预算和库存保持原值。内部切阀保留有效跳过依据，已有失效依据保持失效。

## 故障与诊断

status 保存 active、blocked 和原阻塞代码。忙碌请求直接拒绝，实例阻塞后拒绝后续执行。结束时解除本操作订阅，端口及策略由装配层管理。

预留同步失败时，任务和设备保持旧值。预留刷盘后通信或存储代次变化时，执行器保留两实体预留。UNKNOWN、REJECTED 及结算失败也保留原在途和未知输出候选。

登记写入失败后，执行器仍等待原终态并尝试保存观测。原终态观测自身写入失败时，执行器返回 observation_not_durable。[事实策略](<../../src/infrastructure/device/journal-device-policy.ts>)保留未持久化证据。执行器保持阻塞。

诊断时，按操作 UUID 核对预留、发送意图、登记、原终态和结算。执行器状态保留原代码，写入器提供故障状态，事实策略提供缓冲证据及数量。

## 验证入口

[执行器测试](<../../tests/application/water-valve-executor.test.ts>)覆盖成功事实链、预留同步前不派发、忙碌门禁和输入隔离。旧任务、旧子节点和无效提交身份在派发前拒绝。预留、登记、观测及结算同步失败分别注入真实写入路径。

[共用模拟夹具](<../../tests/fixtures/water-position-runtime.ts>)可在初始化前准备实际阀输出。prepare_valve 选项关闭时沿用原定位准备路径。独立模拟 Pico Worker 验证两条连续流程：

- 抬针、平台查询、平移、Z 查询、下针、切阀。
- 零位移抬针、零位移平移、Z 查询、下针、切阀。

测试核对实际输出、阀版本和稳定时长。完整日志重放后的任务和设备与已发布值相同。两条流程均保留预算、库存、针筒内容和来源。

15 项阀执行器测试通过。共同核心另通过完整加水驱动的 20 项回归，共 2 个文件、35 项测试。类型检查与构建通过，lint 为 0 条错误、93 条复杂度警告。取液由[独立模拟 Pico Worker](<water-intake-valve.md#验证入口>)验证非零抬针和零位移后的切阀、完整重放及同步故障保留。
