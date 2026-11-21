# 连续发布链读取

[文件链解析器](<../../src/infrastructure/persistence/read-publication-chain.ts>)验证初始入口、连续发布记录和全部代次描述，再将链尾交给日志装配。格式、预算与保留规则见[连续不可变发布记录规格](<../spec/persistence-and-recovery.md>)。

## 编码与游标

[发布记录模块](<../../src/infrastructure/persistence/publication-record.ts>)提供闭合 Schema、确定序号路径、编码和解析。摘要覆盖五字段对象的规范编码及末尾 LF。解析复用[元数据校验](<../../src/infrastructure/persistence/publication-validation.ts>)，先检查原始字节规范，再验证字段、路径和摘要。

[PublicationChainCursor](<../../src/infrastructure/persistence/publication-chain.ts>)私存入口摘要、当前 manifest 和累计字节数。历史代次 ID 与规范路径分别保存在私有集合中。consume 全部校验通过后更新链尾。失败时保留独立前缀快照，并停止消费和后续路径请求。

## 文件读取与前缀

readPublicationChain 为每次调用创建独立读取实例，并复制预算输入。读取器顺序打开文件，关闭成功后才解析内容。每个后续代次的前代必须与上一已验证代次一致。

读取器在代次描述完整通过后保存元数据前缀。成功结果另提供 provenance，保存历史代次和两类字节计数。发布读取器复制该来源，再由尾隔离凭据传递给候选准备器。读取或校验失败时，结果保留该前缀和原错误。初始代次未通过时，前缀为空。所有元数据通过后，[PublishedJournalReader](<../../src/infrastructure/persistence/published-journal-reader.ts>)才读取链尾基线、段和证据。历史描述中的业务路径只验证结构。

## 预算与缺失

[文件读取辅助](<../../src/infrastructure/persistence/read-publication-file.ts>)按单文件上限和剩余预算读取，最多多读 1 字节确认超限。读取和关闭同时失败时，结果分别保存两项故障。累计预算造成的文件超限转换为 publication_limit，并保留原错误详情。

数量或发布字节预算耗尽后，下一项只打开、关闭。isPublicationFileMissing 只接受明确原生名称缺失，并核对操作、阶段、结果确定性和关闭故障。[旧发现退役](<../../src/infrastructure/runtime/stale-discovery-retirement.ts>)复用该判断。

## 接入边界

首次初始化、运行目录检查和日志装配已使用统一文件链读取。已有固定入口且无后续记录的目录继续读取。[下一记录准备](<tail-isolation.md#新代次与发布候选>)已接入私存来源与整链预核对。[统一发布协调器](<complete-publication.md>)已通过真实 Worker 的正常换代与尾隔离恢复验证。[独立等待服务](<wait-service-run.md>)已接入恢复写入门禁，当前实例只开放软件等待。设备状态更新与新鲜许可仍待装配。

## 验证

[文件链测试](<../../tests/persistence/read-publication-chain.test.ts>)的 6 项测试通过，覆盖连续两代、历史业务缺失、坏链前缀、严格故障分类和累计预算。[格式与游标测试](<../../tests/persistence/publication-chain.test.ts>)的 13 项回归通过，包含实际数量上限后的下一项探测。

[真实 Worker 用例](<../../tests/persistence/initial-publication.windows.test.ts>)直接准备记录槽，验证链尾选择、设备与库存重建。原初始入口和日志字节保持原值。该用例验证读取与重建，生产发布由后续装配验证。

首轮关键验证合计 7 个文件、88 项测试全部通过。回归包含既有发布装配、尾隔离、运行目录初始化和旧发现退役。类型检查和构建通过。lint 为 0 条错误、43 条警告；新增读取方法复杂度为 13，低于硬上限 20。独立静态审查未发现必改项。
