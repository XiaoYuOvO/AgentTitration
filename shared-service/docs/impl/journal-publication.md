# 已发布日志的只读装配

[PublishedJournalReader](<../../src/infrastructure/persistence/published-journal-reader.ts>)从固定发布入口重建已提交状态。装配支持初始空基线和连续日志段，返回原任务、设备及库存。接口遵守[发布入口规格](<../spec/persistence.md#发布入口只读装配>)。

## 文件读取顺序

1. 读取运行目录内的 journal/manifest.json。
2. 核对代次文件的原字节哈希。
3. 检查代次身份、引用路径和段序列。
4. 核对初始基线的文件哈希与内容哈希。
5. 按引用顺序调用[有界段读取](<journal-reader.md>)。

[发布类型](<../../src/infrastructure/persistence/publication-types.ts>)定义闭合 Schema 和读取结果。[引用验证](<../../src/infrastructure/persistence/publication-validation.ts>)要求规范 JSON、唯一引用和连续边界。初始基线可由后代代次复用。

[文件读取](<../../src/infrastructure/persistence/read-publication-file.ts>)按最多 65536 字节短读，每个元数据文件最多 1048576 字节。文件关闭成功后才解析内容。读取与关闭同时失败时，结果分别保存两项错误。

## 查询与失败结果

read 只执行一次。读取结果区分 verified_prefix、incomplete_tail 和 rejected。失败结果保存阶段、路径和文件或段错误。查询继续返回已验证前缀，尾片段沿用段读取器的报告。

当前装配支持序号 0 的空基线。非零基线返回 unsupported_baseline。完整读取后，recoverySource 开放[受控状态交接](<recovery-handoff.md>)。含尾隔离证据的代次和目录恢复等待启动装配接入。

## 验证

[发布入口验证](<../../tests/persistence/published-journal-reader.test.ts>)包含 15 项测试。主路径检查固定入口、旧基线复用和连续两段。状态交接另检查完整读取、封存及尾片段拒绝。失败路径检查以下内容。

- 代次哈希、身份、引用路径和段序号。
- 基线文件哈希与内容哈希。
- 缺失入口、重复 JSON 键与非零基线。
- 已验证前缀、双故障与文件上限。

[真实 Worker 验证](<../../tests/persistence/simulation-journal-replay.windows.test.ts>)通过同一文件会话读取测试目录的发布引用。已完成 UV 的任务、预算与库存重建一致，确认量为 500 步。[状态交接](<recovery-handoff.md>)另验证新段恢复与再次重建，原段记录和设备操作保持原值。

发布入口、段读取、业务写入与重放共 4 个测试文件、43 项测试通过。类型检查、构建和 lint 均通过。
