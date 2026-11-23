# Windows 目录锁与文件 Worker

实现遵循[Windows 平台规格](<../spec/windows-platform.md>)。目录独占权由主线程持有，业务文件读写、同步与发布由专用 Worker 串行执行。闭段压缩在持锁宿主管理的后台 Worker 中执行，文件操作复用同一后端；调度和压缩格式见[权威日志存储](<journal-storage.md#闭段的物理表示>)。

## 运行目录独占

[WindowsRuntimeOwnership](<../../src/infrastructure/platform/runtime-ownership.ts>)用[Win32 适配器](<../../src/infrastructure/platform/win32-runtime.ts>)读取卷标识、目录文件 ID 和规范路径。校验本机 NTFS 后，它持有运行目录、`locks` 和 `locks/service.lock` 的句柄。锁文件以独占方式打开，目录与锁文件的重解析检查在取得句柄时完成。目录文件 ID 与卷标识用于比对路径别名。

一个 `RuntimeLease` 只登记一个文件会话。登记、解除登记和失效使用原凭据对象。正常退出先关闭文件会话，再按获取的逆序关闭 Win32 句柄。释放句柄中途失败时，下一次释放从尚未关闭的句柄继续。文件会话失效时，独占权保留到服务进程退出。

## 会话调度及故障

[文件会话客户端](<../../src/infrastructure/platform/runtime-file-session.ts>)提供 `startRuntimeFileSession` 与 `startRuntimeWritableFileSession`。客户端把文件凭据关联到 Worker 文件编号并按顺序派发请求。入队复制追加字节并记录输入哈希，使用单调时钟为排队和执行设置一个截止时间。预算同时涵盖已派发请求和队列。请求、回执及文件编号均绑定当前会话标识。[请求分派](<../../src/infrastructure/platform/file-session-worker.ts>)与[回执处理](<../../src/infrastructure/platform/file-session-receipts.ts>)分别使用静态处理器表。

默认 Worker 入口是与客户端一同构建的 `file-session-worker.js`。集成测试可显式传入构建产物的 URL。

派发前过期的请求返回 `not_started`，在途请求超时、回执失配或 Worker 意外退出时，会话失效。在途变更返回 `uncertain`，保留请求身份、路径、偏移、输入及哈希。迟到回执丢弃。关闭时先等待在途请求完成，再核对文件描述符全部关闭且 Worker 正常退出，随后解除目录登记。

## 路径校验、读取与追加

[Worker 路径解析](<../../src/infrastructure/platform/file-session-paths.ts>)将合法的相对路径拆为父目录和名称。Worker 也在请求边界校验字节范围及发布的源文件期望。[文件后端](<../../src/infrastructure/platform/file-session-backend.ts>)启动时核对根目录身份。解析路径时检查根目录仍为原对象，父目录和文件位于同卷且规范路径相符。常规打开比较路径与打开后的文件描述符身份。打开后的读取使用显式偏移，返回实际字节与 EOF。

可写会话以排他标志创建文件。打开已有文件后，`appendFull` 先核对文件长度和预期偏移，再循环处理短写。`sync` 调用 `fsyncSync` 确认文件刷盘。偏移不符属于未开始故障。写入开始后的异常或同步失败进入结果不确定状态。

## 受控目录准备

`ensureDirectory` 要求父目录已存在且通过路径检查。后端以 `mkdirSync` 创建最后一级，并检查目标是普通目录。已有普通目录可以继续使用，已有文件与重解析条目返回故障。

## 凭据文件替换

文件 Worker 从候选 UUID 生成路径，以旧、新两份字节摘要校验当前入口与候选。关闭校验描述符后，通过 `ReplaceFileW` 替换现有凭据，保留目标的访问控制，不生成备份。Worker 重开固定入口，核对候选身份和摘要后返回发布回执。替换及候选准备均在服务独占的运行目录内执行。[Windows 文件替换语义](https://learn.microsoft.com/en-us/windows/win32/api/winbase/nf-winbase-replacefilew)

## 同目录发布

`publishCreateOnly` 校验源和目标共享同一规范父目录，且名称不同。源文件必须已写完、刷盘和关闭创建描述符。提供 `expected_source` 时，后端通过本次打开的源描述符核对长度和分块计算的 SHA-256。接着核对源对象，并调用 `linkSync` 原子建立目标。冲突时返回 `unchanged`，保留原目标。确认源和目标对象身份后删除源，成功返回 `published`。

链接已建立但源清理或关闭失败时，返回 `uncertain`。此时新目标可能已可见，临时源也可能存留。权威恢复按实际入口和发布链判定，不把回执缺失当成发布失败。目录写权限及断电保证见[平台规格](<../spec/windows-platform.md#文件同步与原子发布>)。
