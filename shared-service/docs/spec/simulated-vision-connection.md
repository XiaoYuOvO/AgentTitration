# 模拟视觉连接

独立模拟视觉客户端使用服务发现公布的 `/v1/events`，按[客户端接口](<../../../docs/spec/client-api.md#websocket-通道>)建立 WebSocket。服务启用视觉端点时，握手验证 Bearer 凭据及 vision 用途。每条输入复核凭据版本。

服务保留一条模拟视觉连接。第二条连接返回资源占用。握手成功后发送 `snapshot`，`event_seq` 为 0，`data` 表示当前连接的视觉状态。`stream_id` 由服务分配。重连重新分配 `stream_id` 并从 0 开始编号。

客户端发送 `{type: "heartbeat", service_instance_id, stream_id}` 维持连接。服务返回带连续 `event_seq` 的 `heartbeat`，`data` 为 null。心跳超时、凭据失效及运行会话停止时关闭连接并释放连接名额。二进制帧、无效 JSON、实例或流不匹配均关闭连接。消息大小及输出积压使用运行配置中的消息和 WebSocket 队列限制。

## 固定项目交付

模拟视觉端支持已有连接和在就绪期限内接入的连接。`VisionPort.start` 在服务进程内等待客户端握手。`deliver` 占用匹配连接，并使用 `event` 帧发送 `context` 及固定项目交付数据。连接标识取服务分配的 `stream_id`。

客户端用 `vision_ready` 请求回显视觉会话、计划修订、项目 ID、项目版本和项目哈希，并声明相机与模型是否就绪。服务验证请求封装、本实例、原连接和该次交付的字段。绑定中的其余字段由服务补齐。`VisionPort` 返回就绪候选，由滴定视觉会话复核并记录。收到请求到完成持久化期间，通道尚未发布就绪回执。见[滴定视觉会话](<titration-vision-session.md#端口与协调器>)。

连接保留一个待匹配的协作请求和一个可选的在途加液急刹处理器。过期或字段不匹配的请求返回结构化错误，当前等待继续有效。释放绑定或关闭连接时取消等待并移除急刹处理器。

## 加液和最终判断

服务使用 `mechanical_ready` 交付已持久化的窗口。模拟视觉端按[视觉业务操作](<../../../docs/spec/vision-collaboration.md#ws-业务操作>)回复 `titration_segment`，服务核对会话、计划修订及剂量纪元后交给有限加液驱动。

服务匹配有效 `titration_segment` 时，在同一次 WebSocket 消息处理中为该请求建立急刹处理器。此后至该段执行器结束，客户端可提交 `brake_segment`。服务核对原连接、会话、修订、dose_epoch 和 target_request_id。每段至多触发一次。相同有效请求 ID 共用该次处理，其他目标或已结束的目标返回前置条件错误。原段设备登记刷盘后，服务发布 `segment_registered`，携带绑定、原 request_id、logical_operation_id 和 dose_epoch。

服务在结算后发布 `brake_completed`，携带急刹 request_id、target_request_id、logical_operation_id、dose_epoch、结算 event_id、确认步数和结算后的 progress_seq。未提交设备票据时以零步结算，已提交的单元按原自然完成或受控急刹结果结算。执行器阻塞时返回结构化错误。后续窗口仍通过 `mechanical_ready` 发布。模拟验收覆盖连续发送加液和急刹、登记后的急刹及迟到目标拒绝。先于加液请求的停止及补取中停止分别使用各自的取消边界。

预算耗尽时，服务使用 `final_review_required` 交付判断 ID、关联进度和期限，并附固定视觉绑定。模拟视觉端用 `vision_completed` 或 `vision_needs_more` 答复。两种答复都必须匹配绑定及判断 ID。发布新窗口或最终判断前，运行驱动继续复核当前设备、任务和持久化依据。
