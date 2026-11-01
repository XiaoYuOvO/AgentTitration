# 尾隔离准备与维护记录

[prepareTailIsolation](<../../src/infrastructure/persistence/tail-isolation.ts>)从已验证的尾片段来源生成替代段和独立尾证据。准备入口遵守[候选准备规格](<../spec/persistence.md#尾隔离候选准备>)，返回候选引用。代次发布由维护协调器接入。

## 来源认领

[发布读取器](<../../src/infrastructure/persistence/published-journal-reader.ts>)在 incomplete_tail 完成后，用私有字段保存发布描述与段报告的副本。claimTailIsolation 直接读取真实实例的私有字段。调用必须复用读取时的文件会话。

[目标校验](<../../src/infrastructure/persistence/tail-isolation-targets.ts>)先检查闭合输入，再规范化路径。候选名称与当前发布引用分开。有前缀时提供替代段路径；空前缀时使用 null。输入失败不消耗来源。认领复制完成后，来源只允许使用一次。

公开报告的后续修改不影响私存副本。准备失败后，调用方重新读取发布入口，再用新名称准备。原读取器继续提供诊断查询。

## 字节复制与核对

准备过程依次打开原文件、独占创建候选、分块复制字节。原文件使用只读句柄，目标父目录由运行目录装配预建。单次读取和追加最多 65536 字节。

有效前缀与尾片段分别追加到新文件。每次追加都核对回执的起止偏移。原文件的完整哈希与尾哈希匹配私存报告后，准备过程同步候选。

全部句柄关闭成功后，[候选文件验证器](<../../src/infrastructure/persistence/file-verification.ts>)重读候选，核对长度与哈希。读取上限按引用长度配置。成功结果包含源发布描述、SourceEvidence 和可空的封闭段引用。替代段沿用原段 ID 与已验证边界。

## 新代次与发布候选

[prepareTailPublication](<../../src/infrastructure/persistence/tail-publication.ts>)当前为固定 manifest 来源准备新活动段、代次描述和 manifest 候选。候选尚未用于生产代次发布。[连续发布链](<publication-chain.md>)的来源核对与记录候选仍待接入，目标契约见[发布候选规格](<../spec/persistence.md#隔离后发布候选准备>)。

尾隔离准备器用私有 WeakMap 保存成功结果的副本。snapshotPreparedTail 提供校验副本。claimPreparedTail 在复制成功后标记已认领。调用方修改公开结果或复制结果，都不能改变私存凭据。

[代次组合](<../../src/infrastructure/persistence/tail-publication-plan.ts>)保留原基线与封闭段，加入可空替代段及本次证据。新活动段从已验证末边界的下一序号开始。新路径与已有引用分开，manifest 候选与当前入口同目录。

创建新文件前，入口重新核对当前 manifest 字节。原文件、尾证据和替代段也会重读。全部预核对通过后才认领凭据。新活动段、代次描述和 manifest 候选依次完成独占创建、同步及重读验证。

[CandidatePreparations](<../../src/infrastructure/persistence/candidate-file.ts>)只依赖准备操作。发布子类 CandidateFiles 复用相同候选状态表和原发布算法。成功结果保存源发布描述、新发布描述及 3 个文件引用。当前发布入口保持原值。

## 维护记录与恢复门禁

[维护记录契约](<../../../contracts/src/tail-isolation.ts>)定义闭合的证据引用、payload 和记录。来源证据模型复用同名字段。记录保存证据引用及本次前驱，correlation 为空对象。

发布读取器验证全部证据文件后，配置引用副本。[维护状态](<../../src/infrastructure/persistence/tail-isolation-journal.ts>)验证引用并保存副本。配置只在首行消费前开放一次。

JournalWriter.recordTailIsolation 从维护状态生成草稿。入口复用原写入队列，出队时检查回执与当前边界。同步成功后才保存隔离回执。并发重试返回原回执，实体和恢复门禁保持原值。

恢复源同时复制业务状态与维护状态。重放的隔离回执保留原事件和段身份，批次使用当前 storage_epoch。副本回执冻结。

pending_tail_isolations 显示待记录数。数量在同步成功后减少。存在待记录证据时，恢复提交被拒绝。全部记录刷盘后，恢复候选绑定最新前驱。原写入故障继续提供阶段、尝试事件 ID 和最后可信边界。

[静态重放处理器](<../../src/infrastructure/persistence/simulation-journal-replay.ts>)核对已声明证据，并拒绝内容不符或重复记录。恢复处理器要求此前证据已有隔离回执。后续证据仍允许其前缀内的旧恢复记录重放。维护记录推进验证边界，实体保持原值。

## 故障与残留

[准备结果](<../../src/infrastructure/persistence/tail-isolation-types.ts>)复用候选文件的 prepared 与 failed 状态。失败结果保存阶段、路径和平台错误。各候选分别记录 not_created、created 或 unknown。

打开成功的句柄都会尝试关闭。多个关闭错误按路径分别保存，并与原错误一起返回。存在已创建或创建状态未知的文件时，整体结果为 uncertain。候选文件保留供诊断。

准备入口只创建新文件，不替换发布入口。替代段和尾证据准备完成后，仍需发布新代次并重新验证，才能接入恢复写入。

## 验证

[候选准备测试](<../../tests/persistence/tail-isolation.test.ts>)的 23 项测试通过。尾文件准备包含 13 项，发布候选包含 10 项。主路径覆盖非空与空前缀。来源校验覆盖私存报告隔离、单次认领、目标冲突及文件会话身份。

故障验证覆盖源文件变化、追加或同步失败、回执偏移错误、候选重读损坏及多个关闭错误。已有目标保持原值，失败候选保留供诊断。

发布候选另检查准备结果凭据、当前入口变化和准备后证据损坏。代次文件创建或同步失败时，新活动段保留，当前入口保持原值。

[维护记录测试](<../../tests/persistence/tail-isolation-journal.test.ts>)的 10 项测试通过。主路径检查同步前后状态、并发重试和恢复前驱。故障路径检查同步失败冻结，以及完整不确定行重建后的回执复用。证据验证检查私存副本、内容失配、重复记录与恢复因果顺序。

[真实 Worker 测试](<../../tests/persistence/simulation-journal-replay.windows.test.ts>)从尾片段报告准备全部候选文件，再由夹具切换入口。写入器向已发布活动段依次保存隔离记录和恢复记录。再次读取沿用同一入口。任务确认量为 500 步，旧位置保存为候选。原文件、替代段与尾证据保持原值，设备操作没有重发。

维护记录、业务状态、发布读取与真实 Worker 共 4 个文件、57 项测试通过。类型检查、构建和 lint 通过。生成结果包含 76 份已验证的契约 Schema。维护路径和故障保留已独立审查。
