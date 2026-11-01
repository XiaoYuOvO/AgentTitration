# 首次模拟日志初始化

[initializeSimulationPublication](<../../src/infrastructure/persistence/initial-publication.ts>)保存设备与库存的初始化记录，并发布权威日志入口。调用遵守[首次初始化规格](<../spec/persistence.md#首次模拟日志初始化>)。运行目录装配负责新目录判定、目录持有及父目录创建。

## 输入与提交

入口先复制 SimulationInitializationDraft。草稿通过闭合结构校验后，再调用[快照组合校验](<../../src/infrastructure/simulation/snapshot-validation.ts>)。快照结构、内容哈希和领域语义全部通过后，空业务状态检查实体与声明引用。日志编码器再校验完整记录。

首次文件调用独占创建初始活动段。[JournalWriter](<../../src/infrastructure/persistence/journal-writer.ts>)从序号 1 提交初始化记录，存储代次为 1。提交使用真实追加与同步操作。初始化器在提交结束后关闭活动段句柄。

## 入口发布与重读

初始化器生成初始基线、代次描述和入口候选。基线采用 header 与 footer 两行，覆盖序号 0。代次引用初始活动段，前代为 null。封闭段与尾隔离证据数组为空。

元数据先在内存中复用读取校验器。随后，[候选准备器](<../../src/infrastructure/persistence/candidate-file.ts>)逐个创建文件，同步后关闭并重读。每个元数据文件的上限为 1048576 字节。

[真实 Worker 首次发布](<first-publication.md>)把入口候选移动到固定入口。[发布读取器](<../../src/infrastructure/persistence/published-journal-reader.ts>)再重建全部实体。实际发布描述和最后边界分别与本次计划、初始化回执比较，全部一致才返回 initialized。

成功结果只提供发布描述和回执。[CLI 初始化](<runtime-initialization.md>)调用该入口保存模拟实体。[只读 service run](<read-only-service-run.md>)读取已发布日志。可写恢复门禁和设备许可仍待接入启动装配。

## 故障与旧文件

初始化器返回闭合错误分类。detail 分别保存候选错误、平台原始故障、提交结果和读取错误。追加与同步适配边界在写入器压缩故障前保存原始 PlatformFault。关闭故障独立保存在 close_fault。

失败结果同时保存阶段、路径和文件创建状态。只要文件已创建或创建结果未知，整体结果为 uncertain。首次创建前失败为 not_started。调用方保留文件并停止本次初始化。

所有文件均独占创建。重复调用在初始活动段创建处停止。真实不覆盖改名保护已有发布入口，并保留候选。入口发布后的重读失败同样返回 uncertain，不能据此开放任务执行。

## 验证入口

[真实 Worker 验证](<../../tests/persistence/initial-publication.windows.test.ts>)覆盖初始化、发布后实体重建和重复调用。失败用例覆盖损坏快照、实体引用、同步失败、追加与关闭双故障、已有入口冲突及发布后重读失败。

首轮关键验证共 3 个文件、37 项测试通过。初始化占 6 项，[已发布入口验证](<../../tests/persistence/published-journal-reader.test.ts>)占 29 项，[首次发布验证](<../../tests/platform/runtime-create-publication.windows.test.ts>)占 2 项。

类型检查与构建通过。lint 为 0 条错误、39 条存量警告。独立静态审查发现的快照校验和原始故障保留问题均已修复，复核未发现必改项。
