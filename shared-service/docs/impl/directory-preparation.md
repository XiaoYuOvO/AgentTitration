# 受控目录准备

[可写文件会话](<../../src/infrastructure/platform/runtime-file-session.ts>)通过原目录持有凭据调用 ensureDirectory。[文件 Worker](<../../src/infrastructure/platform/file-session-worker.ts>)规范化路径，[后端](<../../src/infrastructure/platform/file-session-backend.ts>)核对根身份及现有父目录，使用 mkdirSync 创建最后一级，并核对目标为普通目录。

[回执处理器](<../../src/infrastructure/platform/file-session-receipts.ts>)以 directory_ready 结算该调用。派发后超时或回执失配按结果不确定处理，排队请求返回未开始。路径限制、额度与失效状态见[平台规格](<../spec/windows-platform.md#受控子目录准备>)。

[真实 Worker 测试](<../../tests/platform/runtime-directory-session.windows.test.ts>)覆盖 Unicode 目录、重复准备、已有文件、缺失父目录和重解析祖先。
