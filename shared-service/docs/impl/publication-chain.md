# 连续发布记录格式与游标

[发布记录模块](<../../src/infrastructure/persistence/publication-record.ts>)提供闭合 Schema、确定序号路径、编码和解析。[纯内存游标](<../../src/infrastructure/persistence/publication-chain.ts>)保存已验证的发布前缀。格式、预算与保留规则见[连续不可变发布记录规格](<../spec/publication-chain.md>)。

## 编码与解析

encodePublicationRecord 先验证字段和代次路径，再计算五字段对象的规范摘要。readPublicationRecord 复用[元数据校验](<../../src/infrastructure/persistence/publication-validation.ts>)，按原始字节验证规范 JSON，然后检查字段、路径和摘要。固定初始 manifest 保持原格式。

## 游标状态

PublicationChainCursor 从初始入口字节构造，私存入口摘要、当前 manifest 和累计字节数。历史代次 ID 与规范路径分别保存在私有集合中。

consume 先检查预算，再解析记录。序号、前驱和历史唯一性全部通过后，一次更新链尾。失败时保存错误，继续提供独立的前缀快照；后续 consume 与 nextPath 均返回原错误。输入字节和返回副本均不能改变私存链尾。

nextPath 允许探测预算之后的第一项。该项缺失的判断由后续文件解析器负责，游标只处理已经取得的字节。

## 接入边界

当前模块只供纯内存格式与状态验证。PublishedJournalReader 仍从固定 manifest 读取当前装配。统一文件链解析、历史代次元数据验证、下一记录候选与不覆盖发布尚未接入。生产可写恢复继续关闭。

## 验证

[发布链测试](<../../tests/persistence/publication-chain.test.ts>)的 13 项测试通过。主路径包含连续两代、独立摘要依据、实际数量上限及下一项探测。故障路径覆盖前驱、历史复用、字节规范、字段闭合与预算。测试同时验证失败冻结和副本隔离。

首轮关键验证合计 2 个文件、42 项测试通过，包含[既有发布装配](<../../tests/persistence/published-journal-reader.test.ts>)的 29 项回归。类型检查和构建通过。lint 为 0 条错误、42 条警告；新增 consume 的复杂度为 12，低于硬上限 20。独立静态审查与测试复核均未发现必改项。
