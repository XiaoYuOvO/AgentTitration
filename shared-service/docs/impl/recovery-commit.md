# 模拟恢复记录提交与重放

恢复候选通过统一业务写入器保存为 recovery_committed。记录绑定实际事件身份和前驱，刷盘后发布全部实体。契约见[恢复提交规格](<../spec/recovery-state.md#恢复记录与业务提交>)。

## 契约与身份

[恢复提交与记录 Schema](<../../../contracts/src/simulation-commit.ts>)保存完整替换和恢复时刻。previous_boundary 保存紧邻前驱的序号与哈希。恢复事件 ID 由调用方预分配。

[日志校验器](<../../src/infrastructure/persistence/simulation-journal-codec.ts>)验证外壳与声明一致：

- event_id 等于 recovery_event_id。
- record_seq 等于前驱序号加 1。
- prev_record_hash 等于前驱哈希。

[契约生成器](<../../../scripts/generate.mjs>)导出独立 RecoveryCommit 和 RecoveryRecord。两个分支也包含在模拟业务提交与记录中。

## 提交与发布

[业务状态](<../../src/infrastructure/persistence/business-commit-state.ts>)先检查 commit_id。同内容重试返回原回执；不同内容返回身份冲突。

[恢复匹配器](<../../src/infrastructure/persistence/business-recovery-matching.ts>)从全部已提交实体重算候选。匹配器比较完整替换、恢复时刻和两类 ID 列表。预算修改、来源预留释放或遗漏未结束任务均被拒绝。

[日志写入器](<../../src/infrastructure/persistence/journal-writer.ts>)受理时快照化声明身份。出队后，append 在首个 await 前核对当前边界。声明过期时返回 rejected，原实体和文件保持原值，写入器继续健康。

恢复提交沿用预分配事件 ID。普通事件继续使用原生成器。入队校验不消耗生成器。append 与 sync 成功后，写入器统一发布实体和提交索引。同步失败保留原实体，返回不确定结果并冻结写入器。

## 重放

[重放器](<../../src/infrastructure/persistence/simulation-journal-replay.ts>)使用静态恢复处理器。记录先通过同一身份绑定校验，再复用完整业务匹配。失败时保留此前已验证边界和实体。

[发布入口读取器](<journal-publication.md>)可以从空基线和日志重建已提交的恢复状态。[状态交接](<recovery-handoff.md>)将完整实体和索引复制给新段写入器。[恢复装配](<runtime-recovery.md>)已协调新段发布和 commitRecovery。[独立等待服务](<wait-service-run.md>)已使用恢复后的写入器。设备状态更新与新鲜许可仍待装配。

## 验证

[恢复提交测试](<../../tests/persistence/simulation-business-commit.test.ts>)包含 6 项关键验证：

- 提交、重放和幂等保留 500 步预算与 8750 nl 来源预留。
- 预算或预留修改、遗漏任务均被拒绝，哈希有效的伪造恢复记录也被拒绝。
- 已刷盘事实推进前驱后，旧恢复声明被拒绝。
- 同步完成前，查询保持原实体。
- 同步失败时，候选未发布，写入器冻结。
- 外壳必须绑定预分配事件和前驱。

[真实 Worker 测试](<../../tests/persistence/simulation-journal-replay.windows.test.ts>)先重建已完成的 UV，再保存恢复记录。第二次从 manifest 重建后，任务终态保持，旧位置 500 步只保存在候选中。原记录前缀和设备操作保持原值。

恢复提交的 6 项关键用例及真实 Worker 验证通过。完整索引交接和新段验证见[状态交接](<recovery-handoff.md>)。类型检查、构建与独立审查通过。
