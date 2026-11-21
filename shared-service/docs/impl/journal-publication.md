# 已发布日志的只读装配

[PublishedJournalReader](<../../src/infrastructure/persistence/published-journal-reader.ts>)通过[连续发布链读取](<publication-chain.md>)选择当前代次。全部元数据通过后，装配只从链尾基线和连续日志段重建任务、设备与库存。接口遵守[发布入口规格](<../spec/persistence-and-recovery.md>)。

## 文件读取顺序

1. 读取运行目录内的 journal/manifest.json。
2. 核对初始代次文件的哈希、身份与引用结构。
3. 依次验证确定序号的发布记录及对应代次描述。
4. 在明确缺失的下一项结束连续链。
5. 核对链尾基线的文件哈希与内容哈希。
6. 验证链尾引用的原文件与独立尾证据。
7. 按链尾引用顺序调用[有界段读取](<journal-reader.md>)。

[发布类型](<../../src/infrastructure/persistence/publication-types.ts>)定义闭合 Schema 和读取结果。[引用验证](<../../src/infrastructure/persistence/publication-validation.ts>)要求规范 JSON、唯一引用和连续边界。初始基线可由后代代次复用。

[文件读取](<../../src/infrastructure/persistence/read-publication-file.ts>)按最多 65536 字节短读，每个元数据文件最多 1048576 字节。文件关闭成功后才解析内容。读取与关闭同时失败时，结果分别保存两项错误。

## 尾隔离证据

[证据模型](<../../src/infrastructure/persistence/source-evidence-types.ts>)定义 incomplete_tail 的闭合记录。[证据引用验证](<../../src/infrastructure/persistence/source-evidence-references.ts>)关联替代段与原边界。非空前缀对应一个封闭替代段。空前缀沿用链上边界，并使用独立段 ID。

[证据读取](<../../src/infrastructure/persistence/source-evidence-reader.ts>)按声明长度读取原文件和尾证据。单次请求最多 65536 字节，证据文件使用流式哈希。原文件同时计算完整文件、有效前缀和尾片段的哈希。前缀以 LF 结束，尾片段保持非空且不含 LF。

证据验证发生在日志段读取前。失败结果保存 source_evidence 阶段、文件路径和错误。读错误与关闭错误分别保存。全部证据通过后，发布读取器配置[维护证据副本](<tail-isolation.md#维护记录与恢复门禁>)。段读取器再验证替代段的完整记录与末边界。装配层显式投影段字段，证据关联留在代次描述中。完整约束见[尾隔离规格](<../spec/persistence-and-recovery.md>)。

## 查询与失败结果

read 只执行一次。读取结果区分 verified_prefix、incomplete_tail 和 rejected。失败结果保存阶段、路径和文件或段错误。查询继续返回已验证前缀，尾片段沿用段读取器的报告。

当前装配支持序号 0 的空基线。非零基线返回 unsupported_baseline。完整读取后，recoverySource 开放[受控状态交接](<recovery-handoff.md>)。存在尾片段时，可认领私存来源并[准备候选文件](<tail-isolation.md>)。[首次日志初始化](<initial-publication.md>)通过真实 Worker 提交设备与库存，再使用[首次发布](<first-publication.md>)保存入口。目录恢复启动仍待接入。

## 验证

[发布入口验证](<../../tests/persistence/published-journal-reader.test.ts>)包含 29 项测试。主路径检查固定入口、旧基线复用和连续两段。状态交接另检查完整读取、封存及尾片段拒绝。尾隔离证据覆盖非空前缀、空前缀及超过 1 MiB 的流式读取。失败路径检查以下内容。

- 代次哈希、身份、引用路径和段序号。
- 基线文件哈希与内容哈希。
- 缺失入口、重复 JSON 键与非零基线。
- 已验证前缀、双故障与文件上限。
- 证据与替代段失配、尾证据损坏及含 LF 的尾片段。
- 证据短文件、非 EOF 零进展及读关双故障。

[真实 Worker 验证](<../../tests/persistence/simulation-journal-replay.windows.test.ts>)先报告尾片段，再准备替代段与尾证据。夹具切换新入口后，任务、预算与库存重建一致，确认量为 500 步。写入器向新活动段保存隔离记录和恢复记录。再次读取沿用同一入口。原段记录、原文件和尾证据保持原值，设备操作没有重发。

维护记录与恢复主路径共 4 个测试文件、57 项测试通过。新代次文件准备见[发布候选](<tail-isolation.md#新代次与发布候选>)。类型检查、构建和 lint 均通过。证据模型、引用验证、文件生命周期与维护门禁已独立审查。
