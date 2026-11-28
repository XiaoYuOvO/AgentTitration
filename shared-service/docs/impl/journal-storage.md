# 权威日志写入与任务日志查询

权威日志把设备事实和业务变更排入同一序列。设备端口在业务操作和人工查询的发送意图刷盘后发送。服务定时保活通过同一端口收发并汇总。动作执行器在结算刷盘后推进。磁盘记录格式见[持久化与恢复规格](<../spec/persistence-and-recovery.md#权威记录格式>)。

## 写入队列与刷盘边界

`AuthoritativeJournalStore` 持有活动段句柄、预期文件偏移、末条刷盘回执与存储世代。入口捕获本次输入。队列执行时，应用层算好的草稿经 `prepare` 核对当前版本、输入事实、结算身份及变更字段。视觉窗口、滴定终审和恢复等专用入口在队列内读取权威实体，计算一次草稿，再由 `prepareCalculated` 检查身份冲突和共有提交条件。两类入口共用追加、同步和发布顺序。发送意图、协议登记、设备观测按各自事件类型写入。[写入器](<../../src/infrastructure/persistence/journal-writer.ts>)、[设备事实入口](<../../src/infrastructure/device/journal-device-policy.ts>)

写入器为记录分配全局序号，填入段、实例、事件身份和前一条哈希。第一条记录从序号 1 起，前驱哈希为 64 个零。`JournalCodec.encodeTrusted` 按事件类型验证记录，对去掉 `record_hash` 的规范 JSON 取 SHA-256，再编码完整的 UTF-8 行并加 LF。段切换仍接续原序号与哈希。[编码器](<../../src/infrastructure/persistence/journal-codec.ts>)、[规范 JSON](<../../src/infrastructure/persistence/canonical-json.ts>)

`appendFull` 以预期偏移写入整行。返回的起止偏移都吻合后才执行 `sync`。同步成功更新偏移和刷盘回执，随后发布内存变更。业务拒绝返回对应原因；追加失败、偏移异常或同步失败会锁存存储故障，增加存储世代并触发故障信号。回执保留最后确认的边界、尝试写入的事件及写入结果；同步失败时磁盘结果标为不确定。设备停止后尚待落盘的事实由设备策略有界保留。[写入器](<../../src/infrastructure/persistence/journal-writer.ts>)、[设备日志策略](<../../src/infrastructure/device/journal-device-policy.ts>)

业务记录先验证完整的领域载荷，再按权威实体的当前版本编码更新。更新条目保存实体种类、身份、预期版本和 `edits`。每项的首元素是相对实体 `value` 的字段路径。只有路径表示删除，有第二个元素表示设置为该值，含显式 `null`。[增量记录契约](<../../../contracts/src/journal-entity-delta.ts>)。写入摘要覆盖实际存储的载荷。重放检查连续序号，再按 JSON 值复制前一版本并逐项编辑指定路径。前一版本中共用内存对象的字段在副本中各自独立。恢复完整替换后执行事件校验与幂等检查。分页查询按存储记录的关联字段和实体身份筛选，保留基线保存当前完整实体。自动保活的窗口与异常通过同一写入队列刷盘，独立于业务事实索引。

## 提交身份与索引

`commit_id` 与草稿的规范内容哈希组成幂等依据。排在队列中的重试先查已发布提交。内容相同返回原刷盘回执，已有 ID 对应其他内容则返回身份冲突。新提交检查结算键、实体身份、事件依赖、具体业务条件及存储版本。创建要求实体缺失且版本从 0 变为 1，更新从当前版本增加 1。同一实体在一次提交中只能替换一次。任务的固定定义另按[固定定义与发布视图](<validated-domain.md#固定定义与发布视图>)核对。[提交准备与发布](<../../src/infrastructure/persistence/business-commit-state.ts>)

发布函数同时更新按种类和 ID 寻址的实体、在途任务集合、提交摘要及结算键。设备事实按事件 ID 保存，同时按操作 ID 分组。定位依据、启动依据、视觉窗口、滴定有限段和补取分别保存自己的关联索引。进程重启时，重放处理器按记录核对序号、身份、实体版本、历史事实与各业务不变式。通过后，`BusinessCommitState.replay` 将记录中的替换实体和刷盘回执应用到同一组索引。[重放处理器](<../../src/infrastructure/persistence/simulation-journal-replay.ts>)、[实体与索引](<../../src/infrastructure/persistence/business-commit-state.ts>)

## 预留与原始证据

定位、阀和泵的预留记录保存本次在途单元、操作、成员描述及涉及的资源。结算从预留与 `input_event_ids` 找回原始观测，按任务、动作、单元、操作、来源实例、通信纪元和 Pico 请求号匹配。对已登记的原生操作，证据顺序为预留、发送意图、协议登记、设备观测。意图中的命令、资源、配置与布局和标定摘要须与预留相符；清洗并行组还要核对成员身份及终态。领域策略计算数量和下一步，存储层核对当前版本、结算身份与原始依据后发布实体替换。设备管理观测使用[设备事实与投影](<state-projections.md#设备事实与投影>)的专用核对入口。[预留事实匹配](<../../src/infrastructure/persistence/reserved-effect-facts.ts>)、[原生影响提交](<../../src/infrastructure/persistence/native-effect-commit.ts>)

草稿依次核对设备依赖版本、库存依赖版本，以及移液节点在任务进度中引用的库存版本。冲突返回首次失配的依赖。UV 和定位执行器处理故障观测时，共用对事件回执、来源服务实例、通信纪元及 Pico 请求号的匹配，各自处理锁定提交与提交后的任务复核。

## 闭段的物理表示

后台 Worker 把原始 JSONL 按 256 KiB 分成独立 Zstd 帧，在文件末尾用 Zstd 可跳过帧保存各压缩帧的结束偏移与原始总长度。普通 Zstd 解压可还原完整 JSONL。服务按逻辑偏移读取所需帧，每个读取句柄缓存最近解压的一帧。记录跨帧时仍由原分行读取器拼接。

同一运行目录一次处理一个后台文件任务。后台使用运行目录身份和受控文件后端，独立于业务文件 Worker。发布前读取候选文件验证闭段摘要，发布后等待当时正在执行的日志查询结束，再按原文件摘要删除。维护重试失败项，停机在释放运行目录锁前排空在途后台操作。[平台文件会话](<windows-file-session.md>)、[恢复与保留期](<journal-recovery.md>)

## 任务日志分页

首个请求固定末次序号、哈希、活动段 ID 与刷盘偏移。运行层把各闭段和捕获时的活动段范围交给 `TaskLogReader`。读取器从游标的段下标、字节偏移和记录序号继续，逐行校验后按 `correlation.task_id` 或任务实体变更筛选。返回记录标识、类型、时间、实例、段、关联和哈希等元数据。扫描达到记录数或字节数限制时可以返回空页，调用方按继续游标翻页。[运行时查询](<../../src/infrastructure/runtime/runtime-task-logs.ts>)、[分页读取器](<../../src/infrastructure/persistence/task-log-reader.ts>)

默认每页 50 条，上限 200 条。返回数据为 1 MiB 上限预留响应开销，每次最多扫描 1000 条或 4 MiB。游标用本实例密钥计算 HMAC-SHA256，绑定任务、用途、凭据版本及固定范围。恢复、服务实例切换或查询身份变化后，调用方可从首页取得本实例的新范围。[读取限制](<../../src/infrastructure/persistence/task-log-types.ts>)、[签名游标](<../../src/infrastructure/persistence/task-log-cursor.ts>)


非零基线中的保留任务继续按原始序号查询。分页器先取基线内该任务的记录，再续读后续段；已签发游标固定原查询上界。已清理任务的状态接口返回最小摘要，日志接口返回带 `pruned=true` 的空页。归档按任务身份筛选，同段内的其他任务可继续保留完整记录。[归档索引](<../../src/infrastructure/persistence/retention-archive.ts>)、[日志查询](<../../src/infrastructure/runtime/runtime-task-logs.ts>)、[基线发布与清理](<journal-recovery.md#到期维护与非零基线>)
