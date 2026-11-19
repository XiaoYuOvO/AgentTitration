# 模拟视觉连接

独立模拟视觉客户端使用服务发现公布的 `/v1/events`，按[客户端接口](<../../../docs/spec/client-api.md#websocket-通道>)建立 WebSocket。服务启用视觉端点时，握手验证 Bearer 凭据及 vision 用途。每条输入复核凭据版本。

服务保留一条模拟视觉连接。第二条连接返回资源占用。握手成功后发送 `snapshot`，`event_seq` 为 0，`data` 表示当前连接的视觉状态。`stream_id` 由服务分配。重连重新分配 `stream_id` 并从 0 开始编号。

客户端发送 `{type: "heartbeat", service_instance_id, stream_id}` 维持连接。服务返回带连续 `event_seq` 的 `heartbeat`，`data` 为 null。心跳超时、凭据失效及运行会话停止时关闭连接并释放连接名额。二进制帧、无效 JSON、实例或流不匹配均关闭连接。消息大小及输出积压使用运行配置中的消息和 WebSocket 队列限制。

连接接入先验证用途拒绝、快照与心跳顺序、超时和重连。项目交付和滴定业务按[视觉协作](<../../../docs/spec/vision-collaboration.md#ws-业务操作>)接入同一连接。
