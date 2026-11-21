# 滴定视觉绑定、窗口与预算恢复

协议消息和数据边界见[视觉协作契约](<../../../docs/spec/vision-collaboration.md>)与[视觉项目交付规格](<../spec/vision-execution.md>)。机械顺序和确认计量见[滴定机械执行](<titration-execution.md>)。

## 项目资源与连接绑定

[运行时项目端口](<../../src/infrastructure/runtime/runtime-vision-projects.ts>)合并配置资源与已保存项目。受理任务时固定项目版本、内容哈希和模型索引。模拟宿主在设备可用且具有视觉资源时装配 [VisionSocket](<../../src/service/vision-socket.ts>)与 [SocketVisionPort](<../../src/service/socket-vision-port.ts>)。Socket 管理单一连接、用途身份复核、心跳与输出额度。端口维护当前绑定、连接失联通知及释放操作。

[TitrationVisionSession](<../../src/application/tasks/titration/titration-vision-session.ts>)从当前任务读取固定项目，选择可用连接并建立绑定。端口推送项目上下文，校验就绪响应匹配服务实例、任务、动作、计划修订、项目身份和本次视觉会话。绑定经历加载、就绪或失败，每次成功交互仍核对连接当前有效。释放时撤回该绑定的监听。就绪事实由[视觉就绪索引](<../../src/infrastructure/persistence/vision-ready-ledger.ts>)保留，用于开窗与恢复核对。

## 加液窗口与请求身份

[首次开窗](<../../src/application/tasks/core/prepare-vision-window.ts>)把就绪事实、当前动作进度和机械准备联系到新的加液轮次。[后续开窗](<../../src/application/tasks/core/prepare-next-vision-window.ts>)要求上一段已结算，重新核对余量、预算与设备。[补取开窗](<../../src/application/tasks/core/prepare-refill-vision-window.ts>)另关联原补取请求和返回目标后的阀操作。[窗口校验](<../../src/infrastructure/persistence/vision-window-journal-validator.ts>)约束窗口记录的结构及身份。应用从权威写入器读取当前窗口，端口发送 `mechanical_ready` 后匹配本绑定和轮次的请求。一个窗口同时只有一个在途段，重试按请求 ID 与逻辑操作 ID 核对。

## 受控急刹与失联

Socket 的 `brake_segment` 监听绑定原请求 ID、计划修订、视觉会话和加液轮次。预留已保存但发送前收到同段急刹时，执行器可按未发送结案。登记已保存后，[急刹派发](<../../src/application/tasks/titration/titration-brake-dispatch.ts>)仅在能力、纪元和发送许可满足时发出针对原段的 ABORT。[急刹结算](<../../src/application/tasks/titration/titration-abort-settlement.ts>)核对原段与 ABORT 的脉冲事实，结算成功后通知视觉端。

等待窗口请求时连接失联，运行驱动尝试以实时状态停止空闲设备并保存暂停。在途段的失联由[滴定故障停止](<../../src/application/tasks/titration/titration-fault-halt.ts>)按登记身份处理。通用运行期 StopCommand、视觉端主动报告不可用和进程启动的接口要求见[视觉协作契约](../../../docs/spec/vision-collaboration.md)。

## 预算修订与重新就绪

[滴定管理应用](<../../src/application/service-titration-management.ts>)核对管理授权、任务版本、计划修订和暂停 ID。[预算修订](<../../src/application/tasks/titration/titration-budget-revision.ts>)根据目标管现场确认液量、已用量及同管后续计划预算检查容量，保存追加预算。缺省维持普通暂停。管理端明确要求修订并恢复时，先按拟议修订重新交付同一固定项目并取得就绪，再由[原子修订准备](<../../src/application/tasks/core/prepare-atomic-budget-revision.ts>)在写入队列核对任务、设备、授权和连接并提交修订、就绪事实与新窗口。

已修订任务使用[恢复窗口准备](<../../src/application/tasks/titration/prepare-titration-resume-window.ts>)为当前绑定开新窗口。恢复早期就绪暂停时，启动驱动重新交付项目，再从尚未执行的机械阶段继续。完成滴定动作后，后续动作按任务当前索引推进。
