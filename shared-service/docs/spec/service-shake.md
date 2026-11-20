# 单振荡计划的服务受理

## 范围与显式装配

ServiceApplication 接入仅含 1 条 Shake 的计划，使用[完整振荡驱动](<shake-driver.md>)。SupportedPlan.SingleShake 的公开值为 single_shake，装配方须显式加入 supported_plans 并提供 shake_factory。工厂接收原串行提交端口和固定快照，返回 ShakeDriver 的 execute 入口。

默认能力保持 AllWait 和 SingleUv。独立运行会话按[正式振荡装配](<runtime-shake-service.md>)完成 RACK 准备后显式发布 single_shake。请求权限、去重、查询和跨用途实验名额沿用原应用协调器。

## 受理前纯预检

服务驱动构造固定任务受理候选和父节点身份，再调用原 createPositionReservation，以本次设备、时间、父节点及独立预检单元身份检查首个 RACK 往程。该调用复用[Accepted 原子启动](<shake-start.md>)、原 RACK 门禁及两端行程规则，只构造候选，不发布开始状态、不提交记录、不发送命令，也不调用工厂。

缺少工厂或运动前提不足时，受理在登记前拒绝，不占用实验名额。预检错误复用 WaterPositionErrorCode，并通过完整静态映射转换为有限服务错误：InvalidState、InvalidIdentity、InvalidFact 和 PreconditionFailed。原其他动作错误保持原映射。

## 后台执行与原期限继续

任务受理刷盘后返回固定 Accepted 结果，随后创建一个工厂实例。执行请求绑定原动作与父节点。后台每次调用前读回已发布任务，使用当前 task_version；首次从原 Accepted 开始，由首个预留同时发布启动状态。

`Waiting` 结果沿用原 `deadline_at`。服务在串行提交边界外等待停留到期、任务控制提交或服务退出。每次唤醒后重读任务。暂停时等待下一次控制，恢复时按原期限继续。任务、存储和通信代次沿用原驱动的绑定。

原任务接口在 RACK 半程已登记时接受暂停或取消。控制保存原在途单元，完整成功结算保存 RACK 状态和半程进度，再将 `pausing` 转为 `paused`，或将 `cancelling` 转为 `cancelled`。未取得完整成功证据时沿用原故障恢复流程。

已进入 `Dwell` 且无在途单元时，暂停和取消直接提交为 `paused` 或 `cancelled`，保留起点、循环进度和截止时间。暂停保留实验名额，取消释放实验名额。停留推进与控制共用串行提交边界。若停留推进被拒绝且读回确认仅发生本次停留的手动控制，驱动沿已发布状态处理。恢复后使用原截止时间，只有停留推进成功后才准备回程。持久化写入与重放使用相同控制规则。

Succeeded 与 Cancelled 结束后台执行。只有已发布任务终态允许原协调器释放名额。Rejected、Blocked 或异常保留任务与名额，通过 task.get.execution_blocked 报告。重复请求返回原受理结果，后台失败按任务状态处置。

## 结构与验证

SupportedPlan 的完整静态表装配具体 ShakeServiceTaskDriver。服务选项增加 shake_factory，后台失败联合加入 ShakeDriverFailure。预检与运行分别调用原纯预留和完整驱动，物理事实、首次预留、循环和父完成保持既有提交路径。

实际 Pico Worker 测试显式准备 RACK 参考与计数，设备初始化后不预建任务。复用原凭据、请求登记、周期 PING 和内存权威日志。关键验证覆盖：

- 单振荡从 Accepted 空进度完成、固定受理结果、工厂一次创建及全部实体重放；完成后可受理后续任务。
- 原期限等待期间查询可用、请求去重及跨用途名额。到期使用原实例继续。
- Windows 独立服务在 RACK 半程登记后及无在途的停留期间通过 CLI 暂停和取消。核对暂停期间进度、恢复后的发送次数、取消后的 RACK 状态、原截止时间和重放。
- 受理同步前零工厂调用与零运动；默认能力、缺失工厂及运动前提不足在登记前拒绝。
- 首次预留同步失败与 UNKNOWN 保留任务及名额，重复请求不再次执行。

测试夹具为原独立运行准备增加可选 rack_position，在 ARM 前设置参考并建立板计数为 0 的对应设备候选，其他夹具默认路径保持原值。

运行 npm run typecheck、npm run generate、npm run lint，Vitest 逐文件使用 forks、单 Worker 与 8 GiB 堆上限。回归原 ServiceApplication 与 Accepted 振荡启动。每功能最多 3 轮关键验证，方案和代码分别提交。
