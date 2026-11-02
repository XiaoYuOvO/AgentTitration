# 完整前缀换代与恢复发布

[prepareCompletePublication](<../../src/infrastructure/persistence/tail-publication.ts>)从真实日志读取器准备新活动段及代次，发布由统一的 publishRecoveryPublication 完成。接口与行为见[完整前缀换代规格](<../spec/publication-chain.md#完整前缀换代>)。

## 来源与准备

[PublishedJournalReader](<../../src/infrastructure/persistence/published-journal-reader.ts>)在完整读取后私存发布描述、谱系、活动段总结及读取 epoch。claimCompletePublication 只向同一文件会话提供一次独立来源。公开报告的修改不影响该来源。

[代次组合](<../../src/infrastructure/persistence/tail-publication-plan.ts>)复用目标与预算校验。非空原活动段按完整字节数、摘要及末边界加入封闭段，原文件保持原位。空活动段不加入封闭段。新活动段从原边界的下一序号开始，使用新 ID 和路径。

准备器重读全部原业务，再比较活动段摘要与末边界。比较时忽略本次读取 epoch，数据边界仍须一致。候选准备基类负责独占创建、同步、关闭及重读三个文件，并登记私存发布凭据。

## 来源校验与统一发布

[来源校验对象](<../../src/infrastructure/persistence/publication-commit-source.ts>)在准备时构造。CompletePublicationCommitSource 校验完整前缀；TailPublicationSource 校验尾隔离依据。两者提供固定的来源状态、发布描述、末边界与附加引用。

统一协调器先重读原业务，再由来源对象核对真实读取器。尾隔离的替代段和尾文件另按私存长度与摘要重读。协调器向原生不覆盖发布端口传入候选长度与摘要。发布后整链、新代次和末边界全部匹配，结果才携带真实读取器。

未知结果与发布后校验失败继续冻结原凭据。复制结果、错误会话和重复尝试仍被拒绝。来源登记保持模块私有，公开来源对象不能自行登记发布凭据。

## 恢复交接与边界

确认发布的读取器提供 recoverySource。新段写入器仍先保存待记录隔离和恢复记录，再开放业务。正常换代不生成新的尾证据，已有证据仍由读取器验证。

新目录已预建发布子目录。[恢复装配](<runtime-recovery.md>)通过受控目录准备兼容旧目录。[独立等待服务](<wait-service-run.md>)已接入恢复门禁，设备状态更新仍待装配。

## 验证

[候选及发布测试](<../../tests/persistence/tail-isolation.test.ts>)的 73 项测试通过，其中完整前缀换代包含 18 项。主路径覆盖非空、空活动段及连续换代。来源验证覆盖复制、错误会话、重复认领和合法记录前进。候选、关闭故障、发布后边界及三类预算均有回归。epoch 上限拒绝后，合法尝试仍可使用原凭据。

[真实 Worker 验证](<../../tests/persistence/initial-publication.windows.test.ts>)从首次日志取得完整来源，封闭原段，再从协调器返回的读取器交接新段写入器。恢复提交刷盘后门禁解除，再次重建与写入器一致。原日志和初始入口保持原字节。[尾隔离恢复](<../../tests/persistence/simulation-journal-replay.windows.test.ts>)在尾隔离发布后再执行正常换代。已有证据与待隔离状态继续传递给新写入器，随后保存维护与恢复记录，并重建 500 步结算。

第二轮关键验证共 4 个文件、111 项测试全部通过。类型检查和构建通过，lint 为 0 条错误、46 条警告。协调器方法复杂度最高为 16，低于硬上限 20。
