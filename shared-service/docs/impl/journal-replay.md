# 模拟业务日志重放

[SimulationJournalReplay](<../../src/infrastructure/persistence/simulation-journal-replay.ts>)从序号 0 重建已确认的业务状态，遵守[重放规格](<../spec/persistence-and-recovery.md>)。对象校验完整行并提供实体查询。[状态交接](<recovery-handoff.md>)封存已验证前缀，再为新写入器复制完整状态。

## 数据流

consumeLine 先调用原 JournalCodec 验证 LF、闭合 Schema、序号、前驱与内容哈希，再检查 expected_segment_id。静态处理器表覆盖当前 9 种模拟日志事件。[隔离记录](<tail-isolation.md#维护记录与恢复门禁>)核对证据引用并保存维护回执。

事实处理器恢复原实例、事件身份和事实索引。业务处理器把日志 payload 中的提交字段移回端口草稿，再复用 BusinessCommitState 检查引用、版本和事实因果关系。校验通过后，发布实体、提交及结算索引，并推进最后已验证边界。

同内容 commit_id 复用已恢复索引，实体不重复应用。成功事实没有后续结算时，库存和预算保持预留。已保存的[恢复记录](<recovery-commit.md>)应用任务中断和旧物理依据失效。重放不推进任务执行。

storage_epoch 标识当前重建批次。重放回执保留原事件、序号、哈希与段身份，不提供当前设备发送许可。实体和边界查询返回副本。

## 失败状态

第一处失败保存具名错误，状态转为 rejected。后续 consumeLine 继续抛出该错误。实体查询仍读取此前已通过验证的前缀。

恢复装配层负责发布入口、段引用和基线验证。尾片段处置和恢复提交完成后，才能判断是否开放业务写入。

## 验证

[内存日志验证](<../../tests/persistence/simulation-business-commit.test.ts>)包含 4 项重放测试。

- 完整结算和提交幂等。
- 未结算预留保持原值。
- 拒绝哈希有效但业务关联错误的记录。
- 拒绝段身份、LF 和哈希错误。

[真实文件验证](<../../tests/persistence/simulation-journal-replay.windows.test.ts>)从文件 Worker 重读已完成 UV 的日志，重建 500 步、8750 nl 结算。保存恢复记录后，第二次重建验证旧位置只保存在候选中。原记录前缀和设备操作保持原值。测试使用软件模拟 Pico，hardware_verified 仍为 false。

日志重放验证覆盖 17 项内存业务用例和 1 项真实日志用例。类型检查、构建和 lint 通过。[有界段读取](<journal-reader.md>)负责原始文件字节的分帧与尾片段报告。完整启动恢复尚待接入。
