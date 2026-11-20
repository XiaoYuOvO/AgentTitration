# 恢复后的软件等待服务

## 入口与范围

CLI service run 调用 runService。入口复用原目录持有、认证 HTTP、发现发布和清理流程，并使用[恢复装配](<runtime-recovery.md>)准备写入器。

恢复成功后，实例提供计划预览、任务提交、任务查询和请求查询。无恢复阻塞时，按[独立模拟服务](<runtime-uv-service.md>)及[液路准备](<runtime-water-service.md>)准备设备，支持 all_wait、single_uv、single_water。存在未结束任务、设备未决影响或库存占用、未决影响时，实例跳过设备准备，仅支持 all_wait，device_ready 为 false。hardware_verified 始终为 false。

ServiceSnapshot.capabilities.supported_plans 使用 SupportedPlan 枚举的唯一元素数组，替代固定的双元素元组。空数组表示没有已装配计划。客户端与服务使用同一生成 Schema。

ServiceApplication 接受本实例的 supported_plans，并在构造时复制。未提供时使用全等待和单 UV 驱动。驱动选择限定在该集合内，未支持计划在登记请求前返回 UNSUPPORTED_ACTION。UV 工厂可省略，UV 驱动在准备阶段检查工厂可用性。[单加水受理](<service-water.md>)须显式声明 single_water 并提供工厂。正式 HTTP/CLI 宿主按[运行会话规格](<runtime-water-service.md>)显式装配单加水。

## 启动与状态

服务先取得目录独占权，读取有效凭据，再执行恢复。恢复成功后装配 ServiceApplication，使用恢复返回的配置、快照、授权器与写入器。新请求登记属于本次进程，不重建旧请求登记，也不自动驱动旧任务。

BusinessCommitState 和 JournalWriter 提供 `unfinishedTaskIds`，返回仍占用实验名额的任务 ID。非终态任务占用名额，`interrupted` 任务占用名额直至关联案例[人工结案](<../../../docs/spec/reconciliation.md#分步提交>)。启动按 ID 排序选取首项作为 `initial_active_task_id`。纯等待结案刷盘后，服务在受理串行边界内重算名额。同一实例可受理新的纯等待任务。下次启动按重放结果和设备、库存状态决定设备装配。

恢复成功的服务发布 `startup_status=ready`、`storage_status=verified` 和本次 `storage_epoch`。`supported_plans` 与 `device_ready` 按本次实际装配报告。未装配设备的等待分支继续使用恢复后的设备状态。任务查询可读取旧终态。尚待核对的 `interrupted` 任务报告 `RECOVERY_REQUIRED`，结案后仍可查询原终态。

HTTP 监听和发现入口确认发布后，实例才开放新提交。存储故障或停止期间，task_submit 能力关闭，提交在请求登记前由存储门禁拒绝。查询继续读取已发布状态。

## 诊断与启动失败

配置或日志内容无效，或恢复读取确认权威必要日志段或基线缺失时，服务提供只读认证诊断。状态原因为 `runtime_validation_failed`，全部业务操作能力位关闭。缺失须由文件打开错误明确确认。服务保留现有日志和发布链。

凭据缺失或无效时拒绝监听和发布。权限、读取或关闭故障，以及恢复进入目录、候选、发布、维护或提交阶段后失败，均停止本次启动。内部诊断保存原恢复结果和独立清理故障。CLI 沿用 `RuntimeServiceResult`，输出仅包含公开状态和结果码。

runReadOnlyService 保留显式只读 API，沿用原校验和 writable_recovery_unavailable 状态。该 API 不执行恢复写入。两个入口共用生命周期，不复制目录、HTTP 与发现清理流程。

## 退出

SIGINT 或 SIGTERM 请求退出时，实例先关闭提交门禁，再中止本次软件等待的 sleep。中止只结束后台驱动，任务保持最后已刷盘状态。下一次启动按恢复规则把未结束任务转为 interrupted。

管理用途通过[管理停机](<service-shutdown.md>)检查实验、设备和写入的空闲状态。受理后，服务停止 HTTP 并等待已受理调用退出。应用 drain 完成后，宿主按[模拟设备退出](<runtime-uv-service.md#退出与资源>)关闭设备。服务随后撤销本实例发现入口，排空文件会话，最后释放目录独占权。操作系统信号也使用这一清理流程。

等待时钟使用进程退出信号解除定时器和监听器。已经在日志队列中的写入按原串行边界完成。停止门禁阻止后续推进写入。失效文件会话继续保留目录登记，沿用原可执行进程退出规则。

## 关键验证

关键验证使用新建临时目录，覆盖：

- 真实 CLI 恢复启动、认证状态和软件等待提交完成。
- 模拟设备准备后完成单 UV 和单加水，实例能力声明 all_wait、single_uv、single_water。
- 旧任务恢复阻塞时跳过设备准备，仅声明 all_wait。
- 长等待退出后能释放目录，重启查询为 interrupted。
- 中断任务继续占用名额，新实例不重发旧任务。
- 目录竞争、旧发现退役、正常撤销与原文件字节保留。
- 配置和日志损坏的只读诊断、无效凭据与清理故障。

已有恢复装配、等待及 UV 应用主路径继续回归。
