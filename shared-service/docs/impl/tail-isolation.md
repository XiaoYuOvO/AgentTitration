# 尾隔离准备与维护记录

[prepareTailQuarantine](<../../src/infrastructure/persistence/tail-quarantine.ts>)从已验证的尾片段来源生成替代段和独立尾证据。准备入口遵守[候选准备规格](<../spec/persistence-and-recovery.md>)，返回候选引用。代次发布由维护协调器接入。

## 来源认领

[发布读取器](<../../src/infrastructure/persistence/published-journal-reader.ts>)在 incomplete_tail 完成后，用私有字段保存发布描述与段报告的副本。claimTailQuarantine 直接读取真实实例的私有字段。调用必须复用读取时的文件会话。

[目标校验](<../../src/infrastructure/persistence/tail-isolation-targets.ts>)先检查闭合输入，再规范化路径。候选名称与当前发布引用分开。有前缀时提供替代段路径；空前缀时使用 null。输入失败不消耗来源。认领复制完成后，来源只允许使用一次。

公开报告的后续修改不影响私存副本。准备失败后，调用方重新读取发布入口，再用新名称准备。原读取器继续提供诊断查询。

## 字节复制与核对

准备过程依次打开原文件、独占创建候选、分块复制字节。原文件使用只读句柄，目标父目录由运行目录装配预建。单次读取和追加最多 65536 字节。

有效前缀与尾片段分别追加到新文件。每次追加都核对回执的起止偏移。原文件的完整哈希与尾哈希匹配私存报告后，准备过程同步候选。

全部句柄关闭成功后，[候选文件验证器](<../../src/infrastructure/persistence/file-verification.ts>)重读候选，核对长度与哈希。读取上限按引用长度配置。成功结果包含源发布描述、SourceEvidence 和可空的封闭段引用。替代段沿用原段 ID 与已验证边界。

## 新代次与发布候选

[prepareTailPublication](<../../src/infrastructure/persistence/tail-publication.ts>)从已认定的[发布链来源](<publication-chain.md>)准备新活动段、代次描述和下一发布记录候选。目标与结果遵守[发布候选规格](<../spec/persistence-and-recovery.md>)。

发布读取器私存链尾、历史代次与累计预算。尾隔离准备器用私有 WeakMap 保存完整结果副本。snapshotPreparedTail 提供校验副本。claimPreparedTail 在复制成功后标记已认领。公开副本的修改不影响私存来源。

[代次组合](<../../src/infrastructure/persistence/tail-publication-plan.ts>)保留原基线与封闭段，加入可空替代段及本次证据。新活动段从已验证末边界的下一序号开始。新代次 ID 和数据路径避开历史来源，数据候选拒绝发布命名空间。

发布候选采用规范目录内的随机名称。正式路径由原链序号加 1 推导。组合阶段检查新记录与新代次的累计预算，并生成 source_chain 与 next_chain。准备阶段只创建随机候选，不占用正式记录槽。

创建新文件前，入口重新解析整条发布链，核对原链尾与发布描述。原文件、尾证据和替代段也会重读。全部预核对通过后才认领凭据。整链失败保存在 publication_error，原读取和关闭详情同时保留。尾证据摘要不符沿用 hash_mismatch。

[CandidatePreparations](<../../src/infrastructure/persistence/candidate-file.ts>)依次独占创建、同步并重读新活动段、代次描述与发布记录候选。成功结果保存原链、新链、正式目标及 3 个文件引用。准备器另用 WeakMap 私存结果副本、原尾隔离依据与文件会话。初始入口和已有正式记录保持原位。

## 发布与重读交接

[publishRecoveryPublication](<../../src/infrastructure/persistence/tail-publication.ts>)统一处理尾隔离和[完整前缀换代](<complete-publication.md>)。入口只接受真实准备结果及同一文件会话。复制结果会被拒绝，公开修改不影响私存依据。入口先重放既有不确定结果，再为新尝试验证 epoch。首次受理在等待前标记 publishing。

发布前，协调器用真实读取器重读原业务。读取器验证原基线、封闭段、既有证据与当前尾前缀。协调器再认领该读取器的尾隔离来源，比较原链、描述与完整证据。新活动段、代次、发布候选、替代段及尾文件也全部重读。

协调器用私存候选长度与 SHA-256 调用 publishCreateOnly。明确未发布返回 unchanged。调用异常或不确定回执返回 uncertain，凭据保留原诊断。后续调用继续返回独立诊断副本，epoch 无效也不会改报未发布。

原生发布成功后，协调器重读整链并比较 next_chain，再从新代次重建业务。描述与记录边界全部一致后，结果才携带真实读取器。后续写入器使用该读取器的 recoverySource。隔离记录与恢复提交仍控制恢复门禁。[独立等待服务](<wait-service-run.md>)已使用该门禁开放软件等待。

## 维护记录与恢复门禁

[维护记录契约](<../../../contracts/src/tail-quarantine.ts>)定义闭合的证据引用、payload 和记录。来源证据模型复用同名字段。记录保存证据引用及本次前驱，correlation 为空对象。

发布读取器验证全部证据文件后，配置引用副本。[维护状态](<../../src/infrastructure/persistence/tail-isolation-journal.ts>)验证引用并保存副本。配置只在首行消费前开放一次。

JournalWriter.recordTailQuarantine 从维护状态生成草稿。入口复用原写入队列，出队时检查回执与当前边界。同步成功后才保存隔离回执。并发重试返回原回执，实体和恢复门禁保持原值。

恢复源同时复制业务状态与维护状态。重放的隔离回执保留原事件和段身份，批次使用当前 storage_epoch。副本回执冻结。

pending_tail_isolations 显示待记录数。数量在同步成功后减少。存在待记录证据时，恢复提交被拒绝。全部记录刷盘后，恢复候选绑定最新前驱。原写入故障继续提供阶段、尝试事件 ID 和最后可信边界。

[静态重放处理器](<../../src/infrastructure/persistence/simulation-journal-replay.ts>)核对已声明证据，并拒绝内容不符或重复记录。恢复处理器要求此前证据已有隔离回执。后续证据仍允许其前缀内的旧恢复记录重放。维护记录推进验证边界，实体保持原值。

## 故障与残留

[准备结果](<../../src/infrastructure/persistence/tail-isolation-types.ts>)复用候选文件的 prepared 与 failed 状态。失败结果保存阶段、路径和平台错误。各候选分别记录 not_created、created 或 unknown。

打开成功的句柄都会尝试关闭。多个关闭错误按路径分别保存，并与原错误一起返回。存在已创建或创建状态未知的文件时，整体结果为 uncertain。候选文件保留供诊断。

准备入口只创建新文件，不替换发布入口。替代段和尾证据准备完成后，仍需发布新代次并重新验证，才能接入恢复写入。

## 验证

[候选与发布测试](<../../tests/persistence/tail-isolation.test.ts>)的 73 项测试通过，其中尾隔离回归包含 55 项。主路径覆盖非空与空前缀、已有后续代次及两次连续隔离发布。来源校验覆盖公开副本隔离、单次认领、并发拒绝、历史路径保护及文件会话身份。

故障验证覆盖源文件变化、追加或同步失败、回执偏移错误、候选重读损坏及多个关闭错误。已有目标保持原值，失败候选保留供诊断。

发布候选另检查链尾前进、正式槽保护、三类预算及整链读关双故障。证据摘要损坏仍返回 hash_mismatch。代次文件创建或同步失败时，新活动段保留，当前入口保持原值。

[维护记录测试](<../../tests/persistence/tail-isolation-journal.test.ts>)的 10 项测试通过。主路径检查同步前后状态、并发重试和恢复前驱。故障路径检查同步失败冻结，以及完整不确定行重建后的回执复用。证据验证检查私存副本、内容失配、重复记录与恢复因果顺序。

发布验证覆盖旧业务引用与新候选损坏、目标竞争、异常和不确定回执。发布后验证覆盖坏元数据、坏业务、关闭故障及合法记录边界前进。不确定结果的非法 epoch 重试和诊断副本隔离也已通过。

[真实 Worker 测试](<../../tests/persistence/simulation-journal-replay.windows.test.ts>)调用准备器和发布协调器，再使用返回的真实读取器交接写入器。初始 manifest 保持原字节。写入器向新活动段保存隔离记录与恢复记录，再通过整链重读确认任务、预算和库存。任务确认量为 500 步，旧位置保存为候选。原文件、替代段与尾证据保持原值，设备操作没有重发。

正常换代与尾隔离的第二轮关键验证共 4 个文件、111 项测试全部通过。类型检查和构建通过；lint 为 0 条错误、46 条警告。协调器方法复杂度最高为 16，低于硬上限 20。不确定结果优先级与 epoch 上限均已通过关键回归。
