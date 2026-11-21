# 模拟日志段读取

[SimulationJournalReader](<../../src/infrastructure/persistence/simulation-journal-reader.ts>)从只读文件端口取得原始字节，再交给[日志重放](<journal-replay.md>)恢复实体和索引。段引用及失败行为遵守[有界段读取规格](<../spec/persistence-and-recovery.md>)。

## 读取流程

[段类型](<../../src/infrastructure/persistence/journal-segment-types.ts>)定义闭合的 active、closed 引用和结果。读取前复制并验证引用，再核对起始序号和前驱哈希。封闭段的结束序号必须不小于起始序号。

[分帧器](<../../src/infrastructure/persistence/journal-line-scanner.ts>)使用固定大小的行缓冲。读取块按 LF 字节切分，完整行形成后才解码。文件哈希按原字节累计，重放成功后才增加有效前缀长度。UTF-8 字符可以跨读取块。

closed 段在 EOF 后核对总长度、完整文件哈希及末记录边界。active 段的最后无 LF 字节只形成尾片段报告，提供偏移、长度和哈希。读取器处理 active 后结束该段序列。

## 失败与资源

单次读取可短于请求量。非 EOF 的空读取立即失败，行长度受固定缓冲限制。只有观察到 EOF，结果才包含完整文件哈希。

打开成功后总会尝试关闭文件。读取和关闭同时失败时，原错误保持为主错误，关闭错误保存在 close_fault。首次失败后停止后续段读取，实体查询仍能读取已验证前缀。并发调用返回 busy，原读取继续。

本层只报告原始文件和尾片段。发布入口选择、基线校验、尾片段隔离与恢复提交继续由恢复装配层处理。

## 验证

[内存读取验证](<../../tests/persistence/simulation-journal-reader.test.ts>)覆盖以下主路径。

- 1 字节短读下的中文、emoji 和连续两段。
- 活动段尾片段报告与封闭段尾片段拒绝。
- 封闭段的长度、哈希和结束边界检查。
- 读取与关闭同时失败、零进展和行长度上限。
- 空封闭段范围拒绝与并发 busy。

[真实 Worker 验证](<../../tests/persistence/simulation-journal-replay.windows.test.ts>)由[发布入口装配](<journal-publication.md>)读取初始基线与活动段。段读取使用默认的 65536 字节上限，恢复 500 步 UV 的任务与库存状态。重建前后的业务记录和设备命令保持原值。
