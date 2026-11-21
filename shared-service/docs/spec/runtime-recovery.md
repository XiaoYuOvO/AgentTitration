# 模拟日志恢复装配

## 范围与入口

recoverRuntimeJournal 为持有目录独占权的启动装配准备模拟日志。输入为绑定原 lease 的追加会话，以及本次 service_instance_id 和 storage_epoch。实例标识必须是 UUID。代次必须是安全整数，范围为 1 至 Number.MAX_SAFE_INTEGER 前一值。

入口先验证凭据，再验证运行配置与固定模拟快照。配置校验复用 init 和只读启动的规则。运行配置装载器返回已验证配置与快照，目录检查继续复用该装载器。凭据、配置或日志校验失败时，入口停止恢复。

当前入口提供恢复后的文件写入器。[独立服务](<runtime-wait-service.md>)据此装配 HTTP 与软件等待驱动。模拟设备状态更新与新鲜许可由后续装配接入。

## 来源与发布

入口通过 PublishedJournalReader 读取原连续发布链和业务状态。仅接受 verified_prefix 和 incomplete_tail。已验证状态必须包含配置中的设备，库存必须匹配固定快照中的来源与批次。校验通过后，才准备目录和候选。

目录准备调用同一追加会话的 ensureDirectory。所有输出使用既有标准父目录和随机 UUID 名称。入口准备 journal/publications 与 journal/generations。尾隔离另准备 recovery 和 recovery/tails。

完整前缀使用 prepareCompletePublication。尾片段使用 prepareTailQuarantine，保留原文件，并分别准备尾证据与有效前缀。有效前缀为空时，replacement_path 为 null。尾隔离准备完成后使用 prepareTailPublication。

两种来源均交给 publishRecoveryPublication。入口仅在确认 published 且取得真实重读 Reader 后打开新活动段。原入口、原活动段及旧证据保持原字节。候选、代次与正式记录遵守[连续发布规格](<publication-chain.md>)。

## 维护与恢复提交

入口使用重读 Reader 的真实 recoverySource 构造 JournalWriter。新段从偏移 0 开始，原末边界与存储代次保持关联。写入器继续保持 recovery_pending。

入口依次调用 recordTailQuarantine，覆盖新代次引用的全部证据。已保存的证据返回原幂等回执。全部调用确认 durable 后，入口请求本次恢复提交。

JournalWriter 增加 commitRecovery。请求只包含 recovery_event_id、commit_id、operation_id 和 now_ms。写入器从私存的完整实体集合构造恢复候选，绑定本次最新前驱，再复用普通 commit 队列。调用方不提供任务或库存列表。当前状态必须包含且只包含一个设备。

完整实体输入与业务匹配复用同一构造规则。候选使用 prepareSimulationRecovery，提交契约遵守[恢复状态规格](<recovery-state.md#恢复记录与业务提交>)。当前写入器不处于恢复门禁时，commitRecovery 返回 rejected。原显式 commit 的幂等规则保持原值。

恢复提交必须确认 durable。入口随后重新读取整条发布链，核对代次与恢复回执边界。全部通过后，入口返回配置、凭据授权器、发布值、恢复回执及新段写入器和文件句柄。成功返回的写入器 recovery_pending 为 false。

## 故障与资源

结果使用 ready 和 failed 闭合枚举。失败保存阶段、闭合错误分类与原始读取、候选、平台或提交结果。失败结果不返回写入器。恢复中途已创建或发布的文件保留原位。

新段句柄仅在成功时转交调用方。失败时，入口尝试关闭已取得的新段句柄，独立保存关闭故障。调用方继续负责文件会话排空和目录凭据释放。会话失效时，沿用[平台保留规则](<windows-platform.md>)。

恢复入口不监听 HTTP，也不连接设备。任务中断、预留保留和物理已知值失效均由恢复提交保存。后续服务装配只能在 ready 后开放业务；设备运动仍需新鲜证据与独立许可。

## 关键验证

关键验证只使用新建临时目录，覆盖：

- 正常初始化日志恢复，原入口与日志字节保持原值。
- 旧目录缺少发布子目录时受控补建。
- 尾隔离后保存维护记录与恢复提交，并能再次恢复。
- 在途任务由完整状态集合转为 interrupted，预算与来源预留保留。
- 配置或日志拒绝，以及发布、维护或恢复同步失败时停止交接。
- 最终边界核对失败时停止交接，独立保存关闭故障。

init 与只读 service run 的主要调用路径继续回归。
