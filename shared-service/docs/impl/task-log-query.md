# 任务日志分页读取与 HTTP 查询

[TaskLogReader](<../../src/infrastructure/persistence/task-log-reader.ts>)按[任务日志查询规格](<../spec/persistence-and-recovery.md>)提供已捕获文件范围内的只读分页。[运行日志服务](<../../src/infrastructure/runtime/runtime-task-logs.ts>)已接入应用、HTTP 和正式恢复宿主；CLI 与 MCP 通过同一认证 HTTP 接口读取当前页。

## 固定范围与分页

[范围与位置类型](<../../src/infrastructure/persistence/task-log-types.ts>)保存按序文件、首末边界及 through 序号和哈希。构造时校验范围连续性并复制冻结。内部继续位置保存范围下标、字节偏移及前一条记录的序号和哈希。

[分块读取器](<../../src/infrastructure/persistence/task-log-lines.ts>)在捕获长度内请求字节，保留块内剩余内容，按完整 LF 行交给原 JournalCodec.verifyLine。查询另核对段身份及范围末尾边界。已追加但超出捕获长度的内容保持不可见。

单页默认返回 50 项，默认最大 200 项。扫描最多消费 1000 条或 4 MiB，单行上限 1 MiB。达到扫描预算时保留未消费行的原位置，允许空页继续。输出元数据另预留响应和公开游标所需字节，超过本页输出预算的记录留给下一页。

## 任务关联与错误

记录通过 correlation.task_id 或业务 changes 中的任务实体关联。恢复提交即使没有任务级 correlation，也能出现在受影响任务的记录页中；同一事件只返回一次。

[公共元数据契约](<../../../contracts/src/task-log.ts>)使用原事件枚举及关联 Schema，保留事件身份、顺序、时间和哈希。查询不返回 payload，结果复制冻结。

每次文件范围扫描结束、预算耗尽或验证失败后均关闭句柄。读取失败保留原文件故障；同时关闭失败时另保留 close_fault。读取器保持原任务、库存、设备和发布目录。

## 应用、签名游标与正式宿主

[应用查询](<../../src/application/service-application.ts>)通过完整静态表装配具体异步 TaskLogsQuery。入口先验证 TaskRead、参数和任务存在，再调用[只读端口](<../../src/ports/task-logs.ts>)；返回前复核当前凭据和权限。文件读取在业务串行队列外执行。

[游标](<../../src/infrastructure/persistence/task-log-cursor.ts>)使用每个运行日志服务独立生成的 32 字节密钥和 HMAC-SHA256，绑定实例、用途、凭据版本、任务、固定 through 边界、活动段已刷盘长度及内部继续位置。解码先核对签名，再校验闭合结构和身份。旧实例、跨任务或跨用途游标返回 INVALID_REQUEST。

[恢复宿主](<../../src/infrastructure/runtime/recovered-wait-application.ts>)注入已验证发布目录、原文件端口、写入器和配置页限额。JournalWriter.status 公开 durable_offset，沿用 append 与 sync 均成功后才更新的原偏移。日志服务只从签名捕获值重建活动段范围，后续追加记录留待新查询。

[HTTP 路由](<../../src/service/http-service.ts>)提供 GET /v1/tasks/:task_id/logs，严格验证字符串 limit/cursor，并按公共输入和响应 Schema 处理。读取失败返回 503，查询保持零业务写入。

## CLI 命令

[CLI](<../../src/cli.ts>)增加 task logs，通过 management 凭据查询当前页。命令在连接前验证任务 UUID、十进制正整数 limit 和公共输入 Schema，使用 URLSearchParams 编码查询参数。后续页显式传入上页的 next_cursor，每次调用只发一次查询。

```powershell
node dist/shared-service/src/cli.js task logs --runtime "<运行目录>" --task-id "<任务UUID>" --limit 50
node dist/shared-service/src/cli.js task logs --runtime "<运行目录>" --task-id "<任务UUID>" --cursor "<next_cursor>"
```

MCP 的 logs 详情、模式参数与工具计量见[MCP 实现](<../../../dsh/docs/impl/README.md>)。

## 验证入口

[关键测试](<../../tests/persistence/task-log-query.test.ts>)使用真实模拟日志编码器和[分块文件夹具](<../../tests/fixtures/task-log.ts>)，覆盖跨段接续、任务与恢复关联、空页继续、字节预算、捕获边界以及坏哈希和文件故障。

文件核心的 6 项关键测试、原模拟段读取 10 项及发布链读取 29 项均已通过。

应用及 HTTP 增量第 2 轮通过 5 个文件、59 项测试：新 HTTP/游标/刷盘偏移 6 项、读取核心 6 项、原服务应用 3 项、原日志写入与编码 43 项，以及真实运行会话定向 1 项。运行会话文件其余 9 项未在本次定向执行。类型检查、构建及 127 份 Schema 生成通过；lint 为 0 条错误、120 条复杂度警告，比该增量基线增加 2 条。独立只读审查未发现确定缺陷或阻断本增量主流程的覆盖缺口。

[HTTP 测试](<../../tests/service/task-log-http.test.ts>)核对权限、任务与参数、分页零写入、游标绑定、旧边界及读取故障，并验证异步读取期间的凭据轮换。[正式 CLI 用例](<../../tests/service/service-run.windows.test.ts>)通过 task logs 读取等待任务的 TaskAccepted 记录并续页，读取添加生命周期和 EffectCommitted，重启后重新查询旧记录并拒绝旧游标。

CLI/MCP 客户端增量的 4 个文件、27 项关键测试通过。MCP 顶层任务标识补齐后的第 2 轮复验也通过；CLI 沿用未变化的首轮结果。类型检查、构建、127 份 Schema 生成通过；lint 为 0 条错误、120 条复杂度警告，客户端增量未增加警告。完整阶段证据及运行文件的定向范围见[M1-G1 验收](<../../../docs/impl/m1-g1-acceptance.md>)。
