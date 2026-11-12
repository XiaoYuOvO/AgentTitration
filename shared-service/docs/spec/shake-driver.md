# 振荡循环与停留驱动

## 范围

ShakeDriver 串联[振荡正式单元执行器](<shake-position-executor.md>)，从当前有效振荡进度完成固定次数往返。固定起点、循环计数、停留期限及成功事实遵守[振荡预留规格](<shake-transition.md>)。本增量返回已发布 Done 任务，父动作结果、任务最终状态和服务准入后续接入。

## 入口与上下文

请求绑定任务、当前任务版本、父 action_id/action_index/node_id 及关联信息。构造参数复用单元执行器依赖，另注入 next_id UUID 工厂。请求和快照引用在入口及构造时独立复制。结果使用 Succeeded、Waiting、Rejected、Blocked 闭合枚举，错误保留驱动及单元执行器的有限代码联合。

专用上下文复用 ValidatedTaskDefinition，读取当前任务与设备，核对 Running、无暂停/取消/在途、固定动作与身份、循环总数及阶段完成关系。旧版本或错误身份在首次派发前普通拒绝。阶段从完整 ShakeStage 集合收窄；Inspect 可无起点，其他阶段须保留固定起点。Done 要求循环数等于固定次数。

## 阶段与读回

完整静态表装配具体处理器：Inspect/Outward/Return 调用半程 execute；Dwell 未到期返回原期限与剩余毫秒，到期调用 advance；Done 读取结果并返回成功。每次半程或推进分配独立操作和提交身份，单元另分配独立 unit_id。

每次阶段决策前读取已发布状态。一次半程成功应增加两个任务版本及两个设备版本；停留推进只增加一个任务版本。完成或等待本身无版本增量。每次成功后核对任务存储版本、task_version 和设备版本，下一阶段仍复核原固定任务及身份。

## 等待续跑与故障

等待是可继续调用的结果，不阻塞驱动实例。提前调用保留原期限，任务、设备、库存、发送次数和日志均保持原值。到期后按当前任务版本继续；可从同一实例或当前持久化 Dwell 创建的新实例继续，恢复后的 interrupted 任务仍拒绝执行。

同一实例保存原固定任务、任务与动作身份、存储代次和通信代次。等待期间不替换这些绑定；续跑前重查。普通请求身份或版本失配返回拒绝。已受理后，阶段失败、额外状态变更、存储或通信代次变化及异常阻塞驱动，并保留原失败代码，后续返回 DriverBlocked。忙碌时拒绝并发请求。

原单元执行器负责所有预留、原始事实与结算。UNKNOWN 或结算失败保留原在途状态，驱动停止后续运动。驱动只负责调度，不自动重发或修改旧运行数据。

## 验证

实现放在 application/tasks/shake-driver*.ts；共享模拟运行夹具由既有正式发送测试提取，单元与驱动测试复用实际 Pico Worker 和 DevicePort。测试覆盖连续多循环及完整重放、原期限/提前调用零写入、新实例从 Dwell 继续、旧身份与版本、忙碌、预留失败/UNKNOWN 阻断、等待后存储及通信代次变化。库存、液路和固定起点保持原值。

执行 npm run typecheck、npm run generate（含构建和 127 份现有 Schema）、npm run lint；测试按文件运行 node --max-old-space-size=8192 node_modules/vitest/vitest.mjs run <文件> --pool=forks --maxWorkers=1 --execArgv=--max-old-space-size=8192。回归正式振荡单元与持久化用例，每功能最多 3 轮关键验证，方案与代码分别提交。
