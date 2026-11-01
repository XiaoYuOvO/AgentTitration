# 尾隔离候选文件准备

[prepareTailIsolation](<../../src/infrastructure/persistence/tail-isolation.ts>)从已验证的尾片段来源生成替代段和独立尾证据。准备入口遵守[候选准备规格](<../spec/persistence.md#尾隔离候选准备>)，返回候选引用。代次发布由维护协调器接入。

## 来源认领

[发布读取器](<../../src/infrastructure/persistence/published-journal-reader.ts>)在 incomplete_tail 完成后，用私有字段保存发布描述与段报告的副本。claimTailIsolation 直接读取真实实例的私有字段。调用必须复用读取时的文件会话。

[目标校验](<../../src/infrastructure/persistence/tail-isolation-targets.ts>)先检查闭合输入，再规范化路径。候选名称与当前发布引用分开。有前缀时提供替代段路径；空前缀时使用 null。输入失败不消耗来源。认领复制完成后，来源只允许使用一次。

公开报告的后续修改不影响私存副本。准备失败后，调用方重新读取发布入口，再用新名称准备。原读取器继续提供诊断查询。

## 字节复制与核对

准备过程依次打开原文件、独占创建候选、分块复制字节。原文件使用只读句柄，目标父目录由运行目录装配预建。单次读取和追加最多 65536 字节。

有效前缀与尾片段分别追加到新文件。每次追加都核对回执的起止偏移。原文件的完整哈希与尾哈希匹配私存报告后，准备过程同步候选。

全部句柄关闭成功后，[候选文件验证器](<../../src/infrastructure/persistence/file-verification.ts>)重读候选，核对长度与哈希。读取上限按引用长度配置。成功结果包含源发布描述、SourceEvidence 和可空的封闭段引用。替代段沿用原段 ID 与已验证边界。

## 故障与残留

[准备结果](<../../src/infrastructure/persistence/tail-isolation-types.ts>)复用候选文件的 prepared 与 failed 状态。失败结果保存阶段、路径和平台错误。各候选分别记录 not_created、created 或 unknown。

打开成功的句柄都会尝试关闭。多个关闭错误按路径分别保存，并与原错误一起返回。存在已创建或创建状态未知的文件时，整体结果为 uncertain。候选文件保留供诊断。

准备入口只创建新文件，不替换发布入口。替代段和尾证据准备完成后，仍需发布新代次并重新验证，才能接入恢复写入。

## 验证

[候选准备测试](<../../tests/persistence/tail-isolation.test.ts>)的 13 项测试通过。主路径覆盖非空与空前缀。来源校验覆盖私存报告隔离、单次认领、目标冲突及文件会话身份。

故障验证覆盖源文件变化、追加或同步失败、回执偏移错误、候选重读损坏及多个关闭错误。已有目标保持原值，失败候选保留供诊断。

[真实 Worker 测试](<../../tests/persistence/simulation-journal-replay.windows.test.ts>)从尾片段报告准备文件，再由夹具发布新引用。恢复后的任务确认量为 500 步。保存恢复记录并再次重建后，原文件、替代段与尾证据保持原值，设备操作没有重发。

候选准备、发布读取和真实 Worker 共 3 个文件、43 项测试通过。类型检查、构建和 lint 通过。来源认领、文件复制与故障保留已独立审查。
