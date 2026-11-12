# 任务日志的有界文件读取

[TaskLogReader](<../../src/infrastructure/persistence/task-log-reader.ts>)按[任务日志查询规格](<../spec/task-log-query.md>)提供已捕获文件范围内的只读分页。当前增量完成文件读取核心；HTTP、运行宿主及 CLI/MCP 入口继续按规格接入。

## 固定范围与分页

[范围与位置类型](<../../src/infrastructure/persistence/task-log-types.ts>)保存按序文件、首末边界及 through 序号和哈希。构造时校验范围连续性并复制冻结。内部继续位置保存范围下标、字节偏移及前一条记录的序号和哈希。

[分块读取器](<../../src/infrastructure/persistence/task-log-lines.ts>)在捕获长度内请求字节，保留块内剩余内容，按完整 LF 行交给原 JournalCodec.verifyLine。查询另核对段身份及范围末尾边界。已追加但超出捕获长度的内容保持不可见。

单页默认返回 50 项，默认最大 200 项。扫描最多消费 1000 条或 4 MiB，单行上限 1 MiB。达到扫描预算时保留未消费行的原位置，允许空页继续。输出元数据另预留响应和公开游标所需字节，超过本页输出预算的记录留给下一页。

## 任务关联与错误

记录通过 correlation.task_id 或业务 changes 中的任务实体关联。恢复提交即使没有任务级 correlation，也能出现在受影响任务的记录页中；同一事件只返回一次。

[公共元数据契约](<../../../contracts/src/task-log.ts>)使用原事件枚举及关联 Schema，保留事件身份、顺序、时间和哈希。查询不返回 payload，结果复制冻结。

每次文件范围扫描结束、预算耗尽或验证失败后均关闭句柄。读取失败保留原文件故障；同时关闭失败时另保留 close_fault。读取器保持原任务、库存、设备和发布目录。

## 验证入口

[关键测试](<../../tests/persistence/task-log-query.test.ts>)使用真实模拟日志编码器和[分块文件夹具](<../../tests/fixtures/task-log.ts>)，覆盖跨段接续、任务与恢复关联、空页继续、字节预算、捕获边界以及坏哈希和文件故障。

第 2 轮通过 3 个文件、45 项测试，其中新增核心测试 6 项，原模拟段读取 10 项，发布链读取 29 项。类型检查、构建及 124 份 Schema 生成通过；lint 为 0 条错误、118 条复杂度警告，比原基线增加 1 条。独立只读审查未发现确定缺陷或阻断当前增量主流程的覆盖缺口。
