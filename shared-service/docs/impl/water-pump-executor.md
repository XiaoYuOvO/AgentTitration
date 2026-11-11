# 加水排液泵单元执行器

[WaterPumpExecutor](<../../src/application/tasks/water-pump-executor.ts>)浅继承[共用泵执行器](<../../src/application/tasks/pump-executor.ts>)，遵守[泵执行器规格](<../spec/water-pump-executor.md>)。原预留、派发、事实保存及成功结算使用同一核心。成功后确认本批预算和余量，再进入抬针阶段。[完整加水驱动](<water-driver.md>)组织后续批次。服务准入见[单加水受理](<service-water.md>)。

## 执行顺序

[请求与结果类型](<../../src/application/tasks/water-pump-execution.ts>)使用闭合状态和错误码。请求固定任务版本、动作及取排液子节点。[专用作用域](<../../src/application/tasks/pump-executor-scope.ts>)核对加水身份，[静态工厂](<../../src/application/tasks/pump-reservation.ts>)选择原加水候选。入口复制并冻结请求，构造时复制固定快照引用。

执行器按以下顺序推进：

1. 读取已发布任务和设备，核对身份与版本。
2. 调用[泵候选构造器](<../../src/application/tasks/water-pump-transition.ts>)准备不透明预留。
3. 提交任务、设备两实体预留，等待刷盘回执。
4. 复核授权、通信代次和完整预留替换值。
5. 订阅本操作观察，派发原 PMOVE 单元。
6. 保存登记，等待原终态并保存观测。
7. 核对 ticket 与原观测，构造成功结算。
8. 提交两实体结算，核对回执及授权后返回成功。

[唯一发送器](<../../src/infrastructure/device/at1-device-port.ts>)在实际发送前保存意图。执行器固定任务、动作、单元、操作和通信代次，Pico 编号由设备端口分配。[泵私存匹配](<../../src/infrastructure/persistence/business-pump-matching.ts>)从原基值和严格关联的原事实重算完整结算。

成功时，已送量累计，预算预留转入已用，针筒余量按精确比例扣减。来源、库存和完成动作依据保持原值。任务进入 lift_after，父动作保持未完成。

## 故障与诊断

status 保存 active、blocked 和原阻塞代码。忙碌请求拒绝，实例阻塞后拒绝后续执行。结束时解除本操作订阅，设备及策略由装配层管理。

预留同步失败时，任务和设备保持旧值。预留发布后发生故障时，执行器保留完整预留。UNKNOWN 和 REJECTED 保留在途单元、预算占用及未知内容候选。

登记写入失败后，执行器继续等待原终态并尝试保存观测。观测自身同步失败时返回 observation_not_durable。[事实策略](<../../src/infrastructure/device/journal-device-policy.ts>)保留故障缓冲中的原证据，执行器保持阻塞。

诊断按操作 UUID 核对预留、意图、登记、原终态和结算。执行器状态保留原阻塞代码，写入器和事实策略分别提供存储故障与未持久化证据。

## 验证入口

[执行器测试](<../../tests/application/water-pump-executor.test.ts>)验证完整事实链和故障保留。预留同步前不派发，忙碌请求拒绝。旧版本、旧子节点和无效提交身份在派发前拒绝。预留、登记、观测及结算同步失败分别注入真实写入路径。

[阶段夹具](<../../tests/fixtures/water-pump-store.ts>)通过模拟初始化及运行进度建立合法泵入口。受理时已用和预留脉冲为 0，运行起点保留本批预算占用。

独立模拟 Pico Worker 分别从非零和零位移定位开始，连续执行下针、切阀和排液。泵成功后由原定位执行器完成抬针，子阶段进入 done。测试核对原始脉冲、预算和余量，并完整重放日志。已发布实体与重放结果相同，父动作仍保持未完成。

关键验证经过 2 轮完成，共 7 个文件、105 项测试。其中 15 项为泵执行器测试。回归包含泵两实体提交、泵候选、阀执行器、定位查询、零位移推进和单 UV 执行器。

类型检查、构建及 93 份 Schema 生成通过。lint 为 0 条错误、75 条复杂度警告。只读审查未发现必改缺陷或主要测试缺口。
