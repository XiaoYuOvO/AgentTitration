# USB 摄像头与视觉项目

共享服务管理其所在 Windows 主机上的视频设备。每台设备在运行目录登记一个 UUID `camera_id`。显示名称可修改。拔插后只按可唯一确认的设备标识复用登记。机械布局的 `camera_position_id` 仍表示滑台位置。

| 接口 | 访问条件与结果 |
|---|---|
| GET /v1/cameras | 管理用途读取全部在线设备及已登记设备。MCP 只读操作者已开放的摄像头。返回 ID、显示名、开放开关和取图状态。 |
| POST /v1/cameras/:camera_id/settings | 管理用途提交 `service_instance_id`、`request_id`、`expected_version`、`name` 和 `agent_visible`。返回 202 和公共请求记录，结果为保存后的摄像头视图。版本冲突要求刷新。 |
| GET /v1/cameras/:camera_id/frame | 返回一张近期采集的 JPEG、帧序号和采集时间。管理用途可查看全部设备，MCP 只能查看开放设备。占用、离线与采集不可用使用不同状态。 |

新设备默认关闭开放开关。开启后授权 MCP 列出、取图和在预览、创建及修订视觉项目时引用该摄像头。关闭后生效于后续取图和项目写入，包括已知 ID 的请求。已保存项目继续按照固定版本执行。

视觉项目可保存 `camera_id`。指定的 ID 纳入项目版本和内容哈希。旧项目省略该字段时沿用已有视觉程序选相机流程，摘要保持原值。项目保存检查登记和权限，允许保存离线相机。现场任务绑定显式 camera_id 时，服务按登记和在线枚举解析 DirectShow 设备替代名，通过 WS context.camera_device_key 交付给视觉程序。视觉程序按该标识独立打开相机，推理和录制使用本地帧。vision_ready 在就绪时回传 camera_device_key，服务核对一致后开窗。指定设备无法打开时报告相机不可用。

管理端与 MCP 预览通过服务独立采集 JPEG。同机多个应用可同时打开设备。独立录像回放验收按[验收契约](managed-vision-acceptance.md)使用注入帧源。
