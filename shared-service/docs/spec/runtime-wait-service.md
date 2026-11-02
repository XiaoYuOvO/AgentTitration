# 恢复后的软件等待服务

## 入口与范围

CLI service run 调用 runService。入口复用原目录持有、认证 HTTP、发现发布和清理流程，并使用[恢复装配](<runtime-recovery.md>)准备写入器。

恢复成功后，实例提供计划预览、任务提交、任务查询和请求查询。当前可提交范围为 all_wait。device_ready 和 hardware_verified 均为 false，实例不连接模拟设备。单 UV 的设备状态更新与新鲜许可由后续装配接入。

ServiceSnapshot.capabilities.supported_plans 使用 SupportedPlan 枚举的唯一元素数组，替代固定的双元素元组。空数组表示没有已装配计划。客户端与服务使用同一生成 Schema。

ServiceApplication 接受本实例的 supported_plans，并在构造时复制。未提供时沿用已实现的全部驱动。驱动选择限定在该集合内，未支持计划在登记请求前返回 UNSUPPORTED_ACTION。UV 工厂可省略，UV 驱动在准备阶段检查工厂可用性。已有 HTTP/CLI 模拟 UV 装配保持原行为。

## 启动与状态

服务先取得目录独占权，读取有效凭据，再执行恢复。恢复成功后装配 ServiceApplication，使用恢复返回的配置、快照、授权器与写入器。新请求登记属于本次进程，不重建旧请求登记，也不自动驱动旧任务。

BusinessCommitState 和 JournalWriter 提供 unfinishedTaskIds，返回私存完整任务集合中尚未结束的 ID 副本。succeeded、failed、cancelled 为已结束状态，interrupted 继续占用实验名额。启动按 ID 排序后选取首项作为 initial_active_task_id；存在任一未结束任务时，新实验被名额门禁拒绝。

恢复成功的服务发布 startup_status=ready、storage_status=verified 和本次 storage_epoch。supported_plans 为 all_wait。设备状态继续使用恢复结果。等待动作不要求设备就绪。任务查询可读取旧终态或 interrupted 状态，旧中断任务保留 RECOVERY_REQUIRED 原因。

HTTP 监听和发现入口确认发布后，实例才开放新提交。存储故障或停止期间，task_submit 能力关闭，提交在请求登记前由存储门禁拒绝。查询继续读取已发布状态。

## 诊断与启动失败

配置或原日志的数据验证失败，且没有平台读取或关闭故障时，服务使用原只读应用提供认证诊断。状态原因为 runtime_validation_failed。全部业务操作能力位关闭。

凭据缺失或无效仍拒绝监听和发布。恢复进入目录、候选、发布、维护或提交阶段后失败时，停止本次启动。文件读取或关闭故障同样停止启动。内部诊断保存原恢复结果和独立清理故障。CLI 沿用 RuntimeServiceResult，不输出凭据或内部原始故障。

runReadOnlyService 保留显式只读 API，沿用原校验和 writable_recovery_unavailable 状态。该 API 不执行恢复写入。两个入口共用生命周期，不复制目录、HTTP 与发现清理流程。

## 退出

SIGINT 或 SIGTERM 请求退出时，实例先关闭提交门禁，再中止本次软件等待的 sleep。中止只结束后台驱动，任务保持最后已刷盘状态。下一次启动按恢复规则把未结束任务转为 interrupted。

服务随后停止 HTTP 并等待已受理调用退出。应用 drain 完成后，服务撤销本实例发现入口，再排空文件会话，最后释放目录独占权。退出不因长等待的剩余期限而挂起。管理 service stop 的空闲门禁仍待接入。

等待时钟使用进程退出信号解除定时器和监听器。已经在日志队列中的写入按原串行边界完成。停止门禁阻止后续推进写入。失效文件会话继续保留目录登记，沿用原可执行进程退出规则。

## 关键验证

关键验证使用新建临时目录，覆盖：

- 真实 CLI 恢复启动、认证状态和软件等待提交完成。
- 单 UV 在请求登记前拒绝，实例能力只声明 all_wait。
- 长等待退出后能释放目录，重启查询为 interrupted。
- 中断任务继续占用名额，新实例不重发旧任务。
- 目录竞争、旧发现退役、正常撤销与原文件字节保留。
- 配置和日志损坏的只读诊断、无效凭据与清理故障。

已有恢复装配、等待及 UV 应用主路径继续回归。
