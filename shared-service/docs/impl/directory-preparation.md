# 受控目录准备

[追加会话](<../../src/infrastructure/platform/runtime-read-session.ts>)提供 ensureDirectory。调用绑定原目录持有凭据。契约见[平台规格](<../spec/windows-platform.md#受控子目录准备>)。旧目录恢复装配可用该方法准备 journal/publications。

## 原生调用与关闭

[NT 绑定](<../../src/infrastructure/platform/nt-relative-native.ts>)增加 EnsureDirectory。参数沿用目录访问权和同步选项，创建处置为 FILE_OPEN_IF。[相对打开](<../../src/infrastructure/platform/nt-relative-file.ts>)检查目录属性与重解析标记。

[文件后端](<../../src/infrastructure/platform/read-session-backend.ts>)沿原根句柄逐段打开父目录。父目录必须已存在。最后一级创建或打开成功后，后端关闭本次目录及父链，再返回成功。临时凭据计入原会话额度。

明确打开失败时，后端清理本次父链，允许继续调用。原生成功后的属性故障和关闭失败返回 uncertain。后端保留现场并停止调用。

## Worker 与客户端

[Worker](<../../src/infrastructure/platform/read-session-worker.ts>)使用 DirectoryHandler 处理 ensure_directory。[回执表](<../../src/infrastructure/platform/read-session-receipts.ts>)使用 DirectoryReceiptHandler 接收 directory_ready。两个处理器均在装配时登记。

客户端先检查路径，再把规范路径送入原队列。目录准备按变更处理。已派发请求的回执失配或超时返回 uncertain。排队请求返回 not_started。失效会话继续保留目录登记。

只读会话保持读取接口。[独立等待服务](<wait-service-run.md>)通过恢复入口准备目录。init 与显式只读启动继续保持旧目录原值。

## 验证入口

[真实 Worker 验证](<../../tests/platform/runtime-directory-session.windows.test.ts>)覆盖：

- 创建发布目录和 Unicode 子目录。
- 重复调用后保留候选与原日志字节。
- 拒绝既有文件、缺失父目录和非法路径。
- 拒绝重解析祖先，保留外部目录内容。
- 排空后解除目录持有登记。

[消息验证](<../../tests/platform/read-session-message.test.ts>)覆盖专用回执、回执失配和迟到成功。[原语验证](<../../tests/platform/nt-relative-file.test.ts>)覆盖目录属性、重解析拒绝及未决调用保留。[只读后端验证](<../../tests/platform/read-session-backend.windows.test.ts>)确认写入门禁。

关键验证共 8 个文件、87 项测试通过。验证包含原追加、只读会话与首次日志发布主路径。类型检查、构建和 lint 通过。
