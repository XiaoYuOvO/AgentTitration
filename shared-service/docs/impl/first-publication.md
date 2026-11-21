# 文件首次发布

[可写文件会话](<../../src/infrastructure/platform/runtime-file-session.ts>)提供 publishCreateOnly。调用遵守[平台规格](<../spec/windows-platform.md#真实-worker-首次发布>)。

[Worker](<../../src/infrastructure/platform/file-session-worker.ts>)规范化源和目标并校验可选的内容期望。[文件后端](<../../src/infrastructure/platform/file-session-backend.ts>)核对父目录和源文件身份，通过原描述符核对源长度与 SHA-256，再以 linkSync 建立目标。名称冲突返回 unchanged。链接成功后核对两个入口的对象身份，调用 unlinkSync 清除源。源清理或句柄关闭失败返回 uncertain，由权威恢复核对已发布目标。

[真实文件 Worker](<../../tests/platform/runtime-create-publication.windows.test.ts>)覆盖 Unicode、内容核对和首份权威入口重建。[发布故障测试](<../../tests/platform/create-only-backend.windows.test.ts>)覆盖名称冲突、源内容读取失败和发布后源清理失败。[客户端消息测试](<../../tests/platform/file-session-message.test.ts>)覆盖队列与结果映射。
