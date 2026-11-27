# Windows USB 摄像头采集

摄像头由共享服务内的 TypeScript 模块管理，平台适配使用 FFmpeg DirectShow。服务配置可选指定 `media.camera_ffmpeg_executable`，未配置时保持摄像头采集关闭。安装验收使用带 DirectShow 的固定 Windows x64 FFmpeg 构建和显式路径。设备发现使用 DirectShow 替代名称作为内部设备标识，同名设备按各自设备标识登记。

服务使用运行目录文件会话持久化配置。登记和设置变更串行发布，持久化成功后才替换已发布视图。摄像头状态和最近视频帧保留在内存。权限与响应遵守[摄像头契约](../../../docs/spec/usb-cameras.md)。

现场视觉交付采用登记设备的 DirectShow 替代名。视觉程序匹配本机视频输入设备并打开该设备，推理和录制共用此次采集。服务的 FFmpeg 采集供管理端与 MCP 按需取图，每台设备同时允许一次 JPEG 编码。独立录像回放仍使用共享内存测试源。
