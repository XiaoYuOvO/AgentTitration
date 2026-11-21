# 已验证状态交接与恢复写入

完整读取发布日志后，新写入器可以认领状态副本并向新段保存恢复记录。接口遵守[状态交接规格](<../spec/persistence-and-recovery.md>)。

## 封存与认领

[发布读取器](<../../src/infrastructure/persistence/published-journal-reader.ts>)只有在 verified_prefix 完成后才开放 recoverySource。[段读取器](<../../src/infrastructure/persistence/simulation-journal-reader.ts>)另检查活动段 EOF、尾片段及关闭结果。读取失败时，原查询前缀继续保留。

[重放器](<../../src/infrastructure/persistence/simulation-journal-replay.ts>)通过私有字段保存状态。sealForRecovery 封存后停止消费日志行。静态 claimRecoveryState 直接读取真实重放对象的私有状态，核对批次、完整边界及目标段 ID。核对成功且复制完成后，源状态只允许认领一次。

[业务状态复制](<../../src/infrastructure/persistence/business-commit-state.ts>)一次复制四类数据：

- 当前实体。
- 提交摘要与原回执。
- 预留及结算身份与原提交。
- 原设备事实、回执及服务实例。

[维护状态](<tail-isolation.md#维护记录与恢复门禁>)同时复制证据引用与隔离回执。复制后的索引回执冻结。新写入器发布实体时，原重放查询保持原值。

## 写入门禁

[JournalWriter](<../../src/infrastructure/persistence/journal-writer.ts>)接收内部 recovery_source。目标使用空段偏移，storage_epoch 和原边界必须匹配恢复源。历史含记录段的 ID 不能复用。

恢复源只用于模拟业务模式。recovery_pending 为 true 时，普通事实在受理时被拒绝。业务先检查已有提交幂等，首次普通业务在追加前被拒绝。旧恢复回执也不解除门禁。

存在待记录隔离证据时，写入器先保存维护记录。记录刷盘后，恢复候选绑定最新前驱。本次[恢复提交](<recovery-commit.md>)完成 append、sync 和实体发布后，recovery_pending 才变为 false。同步失败保留原实体和恢复门禁，并冻结写入器。设备运动仍需新鲜证据和独立许可。

## 校验器装配

[模拟日志 Codec](<../../src/infrastructure/persistence/simulation-journal-codec.ts>)在装配时构造完整静态校验器表。模块导入不实例化全部模拟业务记录校验器。Effect 按 operation 选择 advance 或 position 分支，分别编译及预热完整 Schema。分支使用固定 Schema 对象，公共 AJV 缓存复用编译结果。定位基值及事实核对见[两实体提交](<position-effect-commit.md>)。

[草稿边界校验](<../../src/infrastructure/persistence/business-commit-validation.ts>)按事件类型分派，再选择完整影响分支。本地和模拟模式分别使用完整静态表。公共联合契约保持完整，内部避免执行全集合的大型生成函数。

## 验证

[交接测试](<../../tests/persistence/simulation-business-commit.test.ts>)验证四类索引与事实因果关系保留、单次认领及源查询隔离。测试另检查同步前门禁、旧恢复回执和同步失败。

[发布读取测试](<../../tests/persistence/published-journal-reader.test.ts>)验证未读取或读取中不能交接。尾片段和坏行保留查询前缀，同时拒绝恢复源。

[真实 Worker 测试](<../../tests/persistence/simulation-journal-replay.windows.test.ts>)先验证隔离后的已发布代次，再向新活动段保存隔离记录和恢复记录。再次读取沿用同一入口。旧记录保持原值，位置 500 步只作为候选，设备操作没有重发。

维护记录与恢复主路径共 4 个文件、57 项测试通过。验证按文件启动独立 Node 进程，使用 forks 测试池和 8 GiB 堆上限，覆盖普通主线程栈。类型检查、构建和 lint 通过。维护状态交接、写入门禁和因果顺序已独立审查。

[恢复装配](<runtime-recovery.md>)已协调生产发布、维护记录和完整状态恢复提交。[独立等待服务](<wait-service-run.md>)已接入恢复，设备状态更新仍待装配。
