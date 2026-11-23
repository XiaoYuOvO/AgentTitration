# 日志目录发布与恢复

恢复以运行目录锁保护下的 `journal/manifest.json` 为入口。发布链选择可用世代，世代描述指定基线、闭段、活动段和隔离证据。下次启动从同一入口确定事实边界。目录协议见[持久化与恢复规格](<../spec/persistence-and-recovery.md#发布入口>)。

## 首次发布

`initializeSimulationPublication` 独占创建 `journal/initial.jsonl`，通过写入器提交初始模拟设备和来源库存。成功后分别准备初始空基线、世代描述和同目录的临时清单文件。世代描述绑定基线哈希、序号 0、初始活动段和前驱，清单绑定世代路径和描述文件哈希。每个临时文件依次写入、同步、关闭、核验。最后通过 `publishCreateOnly` 建立固定清单，从固定入口重读并核对初始回执。[初始化](<../../src/infrastructure/persistence/initial-publication.ts>)、[文件准备](<../../src/infrastructure/persistence/candidate-file.ts>)

平台在同一目录内通过硬链接原子建立目标文件，再删除临时文件名。目标已存在时保留其内容。目标已建但删除临时文件名失败时，发布结果待确认，下次恢复从目标文件和发布链核实结果。单凭临时文件无法确认发布结果。[文件会话规格](<../spec/windows-platform.md>)、[文件会话实现](<../../src/infrastructure/platform/runtime-file-session.ts>)

## 连续发布链与段读取

`PublicationChainCursor` 以初始清单原始字节的 SHA-256 为首个前驱。在 `journal/publications/` 依次读取左侧补零的 16 位序号，验证序号连续、上一发布哈希与世代 ID 匹配、新世代 ID 和路径唯一。每个世代描述按清单哈希核对。下一条在打开时明确返回 `ENOENT` 才结束查找；已存在但解析失败的文件会阻止可写恢复。[链读取器](<../../src/infrastructure/persistence/read-publication-chain.ts>)、[前驱与路径核对](<../../src/infrastructure/persistence/publication-chain.ts>)

`PublishedJournalReader` 读取链尾世代引用的基线。基线序号为 0 时读取初始空状态，序号大于 0 时载入基线覆盖的实体、索引和末条回执。读取器核对隔离证据，按闭段、活动段的顺序读取。每个文件按块扫描，以 LF 划分记录，跨块拼接同一行。完整行核对事件 Schema、全局序号、前驱、内容哈希和所属段。闭段另核对文件长度、文件哈希与首尾边界。领域重放逐条恢复实体、事实和索引，失败位置之后的记录不能用于交接。[发布读取器](<../../src/infrastructure/persistence/published-journal-reader.ts>)、[分行扫描](<../../src/infrastructure/persistence/journal-line-scanner.ts>)、[领域重放](<../../src/infrastructure/persistence/simulation-journal-replay.ts>)

## 完整前缀与尾部隔离

活动段完整时，将原活动段的已验证记录纳入闭段目录，原文件供查询和[后台压缩](<journal-storage.md#闭段的物理表示>)使用。活动段在 EOF 出现缺少 LF 的尾部时，读取器保存最后有效偏移。隔离过程重新打开原文件，逐块复制有效前缀和尾部，分别计算长度和 SHA-256。前缀为空时只创建尾部文件。同步并关闭后重读输出，核对原文件、前缀及尾部；有前缀时其最后一字节须为 LF，尾部须完全不含 LF。活动段中间损坏、完整行无效或闭段尾不完整均使恢复失败。[尾部隔离](<../../src/infrastructure/persistence/tail-quarantine.ts>)、[原文件与尾部证据](<../../src/infrastructure/persistence/source-evidence-reader.ts>)

两条路径都准备新的空活动段、世代描述和下一条发布记录。尾部隔离将原段、有效字节数、替代闭段和尾部文件关联到同一证据 ID。发布成功后重读新增发布记录、世代文件、活动段及本次隔离生成的文件，直接交接先前验证的发布链和业务状态。发布结果待确认时，保留临时文件及其引用的文件，供下次持锁恢复核对。[发布准备与核验](<../../src/infrastructure/persistence/tail-publication.ts>)、[世代布局](<../../src/infrastructure/persistence/tail-publication-plan.ts>)

## 恢复交接

`recoverRuntimeJournal` 读取凭据和配置，核对配置中的模拟设备、来源批次，以及配置项目与已发布项目的身份。新写入器以偏移 0 打开新活动段，接续上一条已验证回执。`finalizeForRecovery` 封存领域重放；领取方核对存储世代、回执与新段身份，一次性接手实体、索引及待确认的隔离证据。[运行装配](<../../src/infrastructure/runtime/recover-runtime-journal.ts>)、[状态交接](<../../src/infrastructure/persistence/simulation-journal-replay.ts>)

运行层先按证据保存待写的 `tail_isolated` 记录，再提交 `recovery_committed`。该记录用 `recovery_event_id` 作事件身份，前驱取实际追加前的边界。它在一次提交中撤销过期设备依据、中断非终态任务并更新受影响库存，详见[恢复投影](<state-projections.md#恢复投影>)。普通业务写入在恢复提交刷盘后开放；运行装配再重读新活动段并核对恢复回执，才交出可用写入器和句柄。失败结果包含所在阶段与底层原因，关闭句柄时的故障单独保存。[恢复维护入口](<../../src/infrastructure/runtime/recover-runtime-journal.ts>)、[活动段终点核验](<../../src/infrastructure/persistence/verify-active-journal.ts>)

## 运行中换段

写入器比较本次记录时间与前一条刷盘时间。本地日期变化、时钟回退或时区偏移变化时，先核对当前活动段与末次刷盘回执，再准备和发布新世代，关闭旧句柄并打开新段。新段先写 `segment_published` 连接旧段和新世代，再写触发换段的那条记录。换段接续内存实体和结算索引；只有进程恢复使用恢复提交使设备依据失效。[换段装配](<../../src/infrastructure/runtime/runtime-journal-rollover.ts>)、[写入队列](<journal-storage.md#写入队列与刷盘边界>)


## 到期维护与非零基线

启动恢复提交刷盘后，宿主执行一次保留期维护；常驻期间按 `persistence.maintenance_interval_ms` 调度。写入器在自己的串行队列中检查各任务的结束时间、锁定状态、在途执行、预算预留、设备和库存未决操作，以及当前核对案例。中断任务须已完成核对。到期任务的 UUID、终态及结束时间写入摘要，其他任务继续保留详情。[保留条件及索引](<../../src/infrastructure/persistence/business-commit-state.ts>)、[常驻宿主](<../../src/infrastructure/runtime/recovered-wait-application.ts>)

启动时，运行层在验证历史发布链和日志段的同一次读取中收集任务日志。后续滚动和到期清理只核对当前活动段的偏移和末条回执，补齐该段的任务日志。写入队列在同一边界生成设备、库存、保留任务、幂等和结算索引及原始事实的检查点，与筛选后的日志一起写入新基线。头行保存边界回执，数据按表分行，尾行保存行数和前部字节的 SHA-256。文件同步、关闭并重读后，新世代以整个文件哈希绑定基线，后续段从同一序号和哈希继续。[基线编解码](<../../src/infrastructure/persistence/retention-baseline.ts>)、[维护装配](<../../src/infrastructure/runtime/runtime-journal-retention.ts>)

发布后，运行层从已验证的链末端核对新增发布记录、世代文件、新活动段和基线，再按已替代文件清单处理旧段及旧基线。每项必须来自发布历史，且与当前使用的文件分离。Worker 打开目标，核对长度、SHA-256、父目录与文件身份后删除；文件已缺失视为完成，失败项留待下次维护。读取旧段中的查询结束后才清理对应文件。隔离尾部单独保留并继续核验；原文件的有效前缀与尾部摘要保存在基线。[发布读取](<../../src/infrastructure/persistence/published-journal-reader.ts>)、[文件 Worker](<../../src/infrastructure/platform/file-session-backend.ts>)
