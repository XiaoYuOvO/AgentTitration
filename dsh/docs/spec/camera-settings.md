# 摄像头设置与 Agent 查看

AgentTitration 面板提供「摄像头」设置。面板通过现有管理端远程接口列出本机服务发现的摄像头，任选一台进行预览，显示状态并保存名称及「允许 Agent 查看」。切换或离开页面结束当前预览。

Agent 通过 `query_lab_data` 的 `cameras` 分区读取开放列表，使用 `view_camera` 传入 `camera_id` 取得单张画面。成功取图返回一条 JSON 元数据文本和一个 JPEG MCP image 内容块。能力发现将查看工具归于资源分区。已有 `save_vision_project` 接受同一个 ID。权限和占用语义见[摄像头契约](../../../docs/spec/usb-cameras.md)。
