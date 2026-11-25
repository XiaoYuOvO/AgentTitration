# 滴定视觉绑定、窗口与预算恢复

协议消息和数据边界见[视觉协作契约](<../../../docs/spec/vision-collaboration.md>)与[视觉项目交付规格](<../spec/vision-execution.md>)。机械顺序和确认计量见[滴定机械执行](<titration-execution.md>)。

## 项目资源与连接绑定

[运行时项目端口](<../../src/infrastructure/runtime/runtime-vision-projects.ts>)合并配置资源与已保存项目。受理任务时固定项目版本、内容哈希和模型索引。[运行宿主](<../../src/infrastructure/runtime/recovered-wait-application.ts>)在设备可用且具有视觉资源时装配 [VisionSocket](<../../src/service/vision-socket.ts>)与 [SocketVisionPort](<../../src/service/socket-vision-port.ts>)。Socket 管理单一连接、用途身份复核、心跳与输出额度。端口维护当前绑定、连接失联通知及释放操作。

[TitrationVisionSession](<../../src/application/tasks/titration/titration-vision-session.ts>)从当前任务读取固定项目，选择可用连接并建立绑定；若项目指定了 `camera_id`，在交付前向 `ServiceCameras.acquireVision` 申请视觉采集租约，随 `context` 下发共享内存流信息 `camera_stream`（在释放或故障时回收租约）。端口推送项目上下文，校验就绪响应匹配服务实例、任务、动作、计划修订、项目身份和本次视觉会话。绑定经历加载、就绪或失败，每次成功交互仍核对连接当前有效。释放时撤回该绑定的监听。就绪事实由[视觉就绪索引](<../../src/infrastructure/persistence/vision-ready-ledger.ts>)保留，用于开窗与恢复核对。

有空闲连接时复用，连接已占用时进入就绪失败。缺少连接时，会话把当前任务的模拟标记交给端口；当 `!mock || vision.launch_in_mock` 且配置了可执行文件时，使用[外部视觉进程](<../../src/service/external-vision-process.ts>)解析相对路径并以可见窗口（非 `windowsHide`）启动独立进程。环境变量 `AGENT_TITRATION_RUNTIME_DIRECTORY` 指向本次运行目录。进程启动、连接与项目就绪共用会话的等待期限，超时后仍可复用同一个存活进程。

## 加液窗口、合并提交与请求身份

[首次开窗](<../../src/application/tasks/core/prepare-vision-window.ts>)把就绪事实、当前动作进度和机械准备联系到新的加液轮次。[后续开窗](<../../src/application/tasks/core/prepare-next-vision-window.ts>)要求上一段已结算，重新核对余量、预算与设备。[补取开窗](<../../src/application/tasks/core/prepare-refill-vision-window.ts>)另关联原补取请求和返回目标后的阀操作。[窗口校验](<../../src/infrastructure/persistence/vision-window-journal-validator.ts>)约束窗口记录的结构及身份。为压低段间延迟，[JournalWriter](<../../src/infrastructure/persistence/journal-writer.ts>) 在段尾通过 `appendBatch` 将段观测、可选 ABORT 观测、段结算与下一窗口（或最终判断准备）在单次 `fsync` 中顺序编链写入；端口在推送 `segment_completed` 时一并携带确认计量与 `next_window`（进入补取时推送 `refill_started`、`refill_progress` 与 `refill_completed`）。各内部终点由视觉客户端切换策略，加液请求按同一动作预算累计；可选 `target_flow_ml_min` 由服务换算为合法 `PMOVE speed_raw`。每个窗口允许一个在途段，重试按请求 ID 与逻辑操作 ID 核对。

[排液命令构造](../../src/application/actions/transfer/syringe-dispense-command.ts)用 `reference_steps / reference_nl` 将体积流速换算为脉冲速率，再除以 `steps_per_sec_per_raw` 并取整，最后限幅到设备配置的速度范围。省略速度标度时，计算使用 1。以本机版本 2 的体积标定和原始速度上限 360 为例，0.5 与 1.0 mL/min 在限幅前分别换算为 437 和 875，限幅后均为 360。分段调速验收应选取限幅后仍有不同原始速度的两档，以各段实际发出的 `PMOVE speed_raw` 为依据。现场选档所需的速度标度见[注射泵整程耗时与标定](../../../docs/impl/field-workstation.md#注射泵整程耗时)。

## 运行控制与失联

Socket 的 `brake_segment` 与 `stop_titration_run` 均匹配原请求 ID、计划修订、视觉会话和加液轮次。后者同时校验并封闭当前逻辑操作 ID。未发送时按撤回或未发送结案。登记已保存后，[急刹派发](<../../src/application/tasks/titration/titration-brake-dispatch.ts>)仅在能力、纪元和发送许可满足时发出针对原段的 ABORT。[急刹结算](<../../src/application/tasks/titration/titration-abort-settlement.ts>)核对原段与 ABORT 的脉冲事实，结算后回送 `brake_completed`。没有在途段的停止直接封闭逻辑操作 ID。

[运行驱动](<../../src/application/tasks/titration/titration-run-driver.ts>)在有效视觉绑定内接受提前自然终点和主动不可用。两者关闭加液入口并撤回尚未发送的段。自然终点请求急刹已登记段，并在安全边界终止补取。主动不可用允许原有限段完成。设备停止和确认量成立后，[运行控制提交](<../../src/application/tasks/titration/record-titration-vision-control.ts>)保存原窗口、来源绑定和视觉请求，通过 `vision_control_recorded` 回显刷盘事件和进度序号。主动不可用保存普通暂停。仍有可用预算时要求重新就绪，预算不足时要求修订。

等待窗口请求时失联，运行驱动尝试以实时状态停止空闲设备并保存暂停。在途段失联由[滴定故障停止](<../../src/application/tasks/titration/titration-fault-halt.ts>)针对原段办理 HALT。设备结算不明时保留未决影响。

## 预算修订与重新就绪

[滴定管理应用](<../../src/application/service-titration-management.ts>)核对管理授权、任务版本、计划修订和暂停 ID。[预算修订](<../../src/application/tasks/titration/titration-budget-revision.ts>)根据目标管现场确认液量、已用量及同管后续计划预算检查容量，保存追加预算。缺省维持普通暂停。管理端明确要求修订并恢复时，先按拟议修订重新交付同一固定项目并取得就绪，再由[原子修订准备](<../../src/application/tasks/core/prepare-atomic-budget-revision.ts>)在写入队列核对任务、设备、授权和连接并提交修订、就绪事实与新窗口。

已修订任务使用[恢复窗口准备](<../../src/application/tasks/titration/prepare-titration-resume-window.ts>)为当前绑定开新窗口。恢复早期就绪暂停时，启动驱动重新交付项目，再从尚未执行的机械阶段继续。完成滴定动作后，后续动作按任务当前索引推进。
