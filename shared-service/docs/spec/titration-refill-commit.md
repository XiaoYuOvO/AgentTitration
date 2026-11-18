# 滴定补取请求登记与私存提交

## 范围

将[补取纯准备](<titration-refill-preparation.md>)接入专用真实会话写入口、请求处理记录与完整重放。原余液不足请求只触发一次来源准备，segment_accepted=false；不创建目标加液单元，不保存待补取后发送的旧速度段。实际来源定位、阀泵取液及安全抬针按[补取来源机械链](<titration-refill-source.md>)接入；返回目标派发及新窗口继续接入。待用户决策事项：无。

## 契约与候选装配

新增contracts/titration-refill.ts，TitrationRefillWriteSchema严格保存request、commit_id、operation_id、transfer_node_id、now_ms；request复用原规范段请求。SavedTitrationRefill保存segment_accepted=false及原草稿/回执，readTitrationRefill(request_id)返回独立历史副本。

TitrationLifecycleOperation增加PrepareRefill=prepare_refill；TitrationRefillCommitSchema/RecordSchema为具体闭合单任务变体，加入原生命周期联合。payload严格保存operation、action_result=null、segment_accepted=false、request、binding、window_commit_id、device_id/expected_device_version、inventory_id/expected_inventory_version、transfer_node_id和now_ms。correlation固定task_id、action_id、vision_session_id、request_id、logical_operation_id、operation_id；input_event_ids仅原窗口回执事件，settlement_keys仅titration/request/{request_id}/refill。原生命周期记录格式保持。

prepareTitrationRefillCommit(input,identity:TitrationRefillWriteInput)要求identity.request与input.request相同，复用原纯准备，封装全部版本、请求、范围和因果字段；结果深冻结。codec额外检查日志服务实例同时匹配request和binding。新增Write、Commit、Record三份生成登记。

## 私存与统一请求边界

TitrationRefillLedger保存按request_id的原记录、已消费窗口和结算键，fork深复制。匹配从实际private latest window及当前任务、设备、全部库存重建原候选，窗口ID与完整binding相同，当前请求未登记为补取或有限段，窗口未消费且所有任务无在途单元；完整草稿逐值比较。公开DTO和历史副本不能替代私存依据。

生命周期匹配继续采用完整静态具体处理器，Refill处理器委托该Ledger，并带入实际窗口和段索引；Inspect/Intake/Target保持原重算。有限段Reserve同时拒绝已经登记的补取request_id。补取也拒绝已登记的段request_id；重新分配内部身份或更改请求内容不能改变处理类别。

实体、处理记录及键均在append+sync成功后发布。同步失败保持原任务、开放窗口、预算、库存及旧持久边界，并阻塞写入。重放使用已验证前缀的原窗口、请求记录和实际实体重算，合法Schema/hash不能替代因果依据。恢复关闭窗口并保留补取处理记录、累计已用及未知预算，不自动派发或重解释旧请求。

## 专用入口与幂等

JournalWriter.startTitrationRefill(session,binding_id,input)是唯一运行时补取请求写入口，通用commit拒绝该DTO。入口验证正常模拟存储/恢复门、严格身份、原真实私有绑定与服务实例，先查原请求：相同规范request和同原加载范围返回原AlreadyCommitted回执，内部commit/operation/transfer身份变化不重复准备；内容或类别冲突拒绝。历史只代表原处理，不重新开放窗口。

新请求从原型connectedBinding复核原连接，通过sameVisionScope核对当前私存窗口范围，读取实际私有任务、设备和库存构造草稿。串行队列内先按原真实绑定再次查历史，再在准备及追加前复核实时连接；避免首次sync期间并发相同请求错误拒绝。所有真实会话读取绕过可覆盖实例方法，普通DTO/伪造原型不能授权。队列内业务重算负责实体/库存陈旧拒绝。

本入口只写入来源准备，不产生发送意图或在途单元；后续实际补取驱动仍须采用原设备发送授权与故障控制。历史查询不构成运动授权。

## 实现和验收

契约/验证/生成可在限定文件并行；主Agent维护纯装配、Ledger、业务状态和writer，测试另在新fixture/持久化文件中编写。最多主Agent加2个活跃子Agent，命令验证集中由主Agent执行。

关键范围：真实Worker先完成100nl并发布新窗口，再以400.5nl余液接收450nl补取请求，保存未受理加液段记录、保留used4/reserved0、关闭窗口，设备/库存不变；相同规范请求更换内部身份及首次sync并发返回原回执；与已登记段互斥；通用DTO/假会话、队列失联、陈旧库存和实体拒绝；同步失败零发布、合法结构/hash篡改及恢复保留历史并拒绝旧会话。

执行npm run typecheck、npm run generate（含build）、npm run lint；Vitest按文件node --max-old-space-size=8192 node_modules/vitest/vitest.mjs run <file> --pool=forks --maxWorkers=1 --execArgv=--max-old-space-size=8192，新持久化/纯准备及原有限段/连续窗口作为回归。最多3轮关键验证，方案先独立提交，保留用户文件和旧数据。M1-G2全部验收后立即暂停人工审查。
