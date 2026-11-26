# 摄像头采集与验收

服务停止时，在运行目录的 `config/service.json` 的 `media` 中填写 `camera_ffmpeg_executable`，指向带 DirectShow 的 Windows x64 FFmpeg。可使用相对于运行目录的路径。保留 FFmpeg 构建所需的 DLL，再启动服务。离线部署时，准备仓库软件包和通过设备验收的 FFmpeg 分发目录。

[设备适配](../../src/infrastructure/platform/ffmpeg-camera.ts)解析 DirectShow 设备名和替代名，探测支持模式或采用约定分辨率启动 FFmpeg 输出 `rawvideo`（`bgr24`）帧流，并提供按需单帧 BGR24 转 JPEG 编码。[共享内存模块](../../src/infrastructure/platform/win32-shared-camera.ts)基于 `koffi` 封装 Win32 `CreateFileMappingW`/`MapViewOfFile` 与 `CreateEventW`/`SetEvent` 维护三缓冲 BGR24 槽位。[摄像头服务](../../src/application/service-cameras.ts)为每台活跃摄像头维护一个 [CameraCapture](../../src/application/camera-capture.ts) 实例：`acquireVision` 返回带共享内存描述符 `camera_stream` 的视觉租约供滴定上下文下发；`snapshot` 从活跃槽拷贝单帧编码 JPEG（预览响应上限为 512 KiB），采集失败清除缓存，所有消费者释放后回收进程与共享内存。

摄像头设置通过管理用途按预期版本提交。通用请求登记处理重复与冲突，设置通过运行目录文件会话发布到 `config/cameras-<版本>.json`。MCP 只读开放设备，取图发出前复核授权。图片只在内存和请求响应中传输。

## 主机复核

Windows 验收使用 OBS-Camera。使用正式构建的采集模块对照两段各 12 秒的运行。视觉测试消费者单独取帧时收到 722 帧（60.10 fps），最大帧间隔 33.47 ms。并发期间收到 720 帧（60.00 fps），最大帧间隔 40.74 ms。MCP 用途同时读取 60 张 JPEG，最大 65004 字节，全程只打开一次采集。实际 C# 推理、录制与同源 MCP 预览已用指定录像验证，USB 实物摄像头的并发性能留待现场测量。[受管视觉验收](managed-vision-acceptance.md)

从仓库根目录执行。

```powershell
npm run build
$env:AT_CAMERA_TEST_FFMPEG = (Get-Command ffmpeg).Source
$env:AT_CAMERA_TEST_OBS = 'OBS-Camera'
npx vitest run shared-service/tests/service/camera-capture.test.ts dsh/tests/camera-runtime.windows.test.ts --no-file-parallelism
```

正式服务验收从临时运行目录启动，核对管理预览、MCP 图片内容、开关撤销、项目保存和重启后的登记。验收不保存桌面画面。
