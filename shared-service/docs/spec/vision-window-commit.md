# 首次机械就绪窗口提交

## 范围

消费[可信视觉就绪记录](<vision-ready-observation.md>)，在原Vision/Done机械前提与当前真实会话仍有效时发布首次dose_epoch，遵守[视觉协作](<../../../docs/spec/vision-collaboration.md#上下文与就绪>)。仅更新任务窗口、节点位置和版本；预算零已用/预留、针筒内容、轴泵资源和来源库存保持。窗口提交不创建泵单元，也不受理加液段。

本轮同时实现单任务提交、最新事实重算、专用实时写入口、幂等结果及恢复关闭旧窗口。[有限段](<titration-segment-commit.md>)消费初始窗口，[后续窗口](<next-vision-window.md>)复核原完整段和当前实体。真实WS事件发送、补取/终点和正式滴定驱动继续接入，待用户决策事项：无。

## 严格契约与纯候选

新增contracts/vision-window-commit.ts，导出VisionWindowIdentitySchema、VisionWindowCommitSchema、VisionWindowRecordSchema。身份包含commit_id、operation_id、dose_epoch、now_ms，字段严格关闭，UUID及整数时间有效。VisionContextOperation.OpenWindow=open_window使用JournalEventType.VisionContextCommitted。

提交correlation固定task_id、action_id、vision_session_id和operation_id；payload保存operation、action_result=null、完整binding、ready_event_id、dose_epoch和now_ms。input_event_ids恰为原ready事实event_id；settlement_keys为vision/{binding_id}/open_window。changes只有原任务替换及expected_version。日志头服务实例须匹配binding，关联字段须逐值一致。

prepareVisionWindowCommit从TitrationVisionContext复核原Vision/Done、零预算、空窗口及完整机械/项目初值，校验SavedVisionReady与当前重建binding和相机/模型声明一致。任务entity.version、task_version、progress_seq及父node_index各增1，updated_at使用有效时间且不回退；dose_epoch取预分配新UUID，原父/传输身份、Done阶段、固定会话及空段保持。结果深冻结。

## 私存与重放

VisionReadyLedger保存已发布窗口、按任务的最后窗口、结算键和已用dose_epoch，并在fork时深复制。匹配从私有原ready索引取得记录，必须为该任务最后发布的绑定，event_id匹配，且本绑定尚未打开首次窗口、dose_epoch未使用。再用实际当前任务和设备调用同一纯候选重建完整提交，逐值比较；调用方提供的历史副本不能替代私存事实。

VisionContextCommitted加入模拟业务提交及记录Schema联合、具体验证器和完整静态replay处理器。重放以已验证前缀的私有事实和实体重算，按因果顺序接受窗口，已发布后才更新索引与结算键。合法结构和哈希不能替代最新绑定、原事实及完整替换值检查。

## 专用实时写入

JournalWriter.openVisionWindow(session,binding_id,identity)是唯一运行时窗口写入口。通用commit即使收到合法窗口DTO也拒绝；私有#commitSnapshot复用原提交、同步和发布流程，只有专用入口能传入实时会话检查。

专用入口复核真实会话的ECMAScript私有状态、写入器服务实例、存储/恢复门及有效身份。尚未提交时读取当前ready和实际私有latest事实，二者逐值相同、receipt.storage_epoch匹配，并由实际实体构造候选。进入串行队列后，在准备和追加前再次确认当前ready仍逐值相同，原实例、绑定和上下文未失效。同步成功后才发布任务及窗口索引；同步失败保持原实体、空窗口和旧边界并阻塞写入。

原绑定仍由真实会话持有时，相同identity重复返回原AlreadyCommitted回执而不重新开放窗口；不同identity复用commit_id或修改窗口内容拒绝。缓存结果只代表原提交，不放宽当前加液条件。readVisionWindow(commit_id)和readLatestVisionWindow(task_id)为独立副本的历史查询。

窗口发布会改变任务版本，原加载会话的ready快照随后失效。后续加液应使用已提交绑定及窗口、当前实体和实时连接，不能反复采用加载前实体；原会话仍可显式释放原绑定。

## 恢复

原RecoveryCommitted把未结束任务标为Interrupted并关闭滴定非空dose_epoch，保留预算、在途单元和未决影响。视觉事实与窗口历史继续可查；旧服务实例、旧会话或旧窗口候选均不能重新打开。恢复对其他动作进度保持原行为，恢复不追加加液或释放未知预算。

## 关键验证

新增纯候选与持久化测试，复用两条真实Worker机械入口和原可信事实前缀，重点验证：

- 可信余液及完整取液两入口经真实就绪记录打开首次窗口，任务原子发布、整链重放和幂等；预算/物理/库存保持。
- 缺事实、旧绑定、过期实体、已开放窗口或复用nonce拒绝；通用commit、DTO/原型对象和失效真实会话不能开放窗口。
- 队列等待期间释放/断开/实体改变在追加前拒绝；同步前零发布和同步故障保留旧边界。
- 合法Schema/哈希篡改窗口、预算、绑定、事实关联和替换值在私存/重放拒绝；历史副本隔离，正式恢复关闭旧窗口并拒绝旧候选。

主Agent统一运行typecheck、generate（含构建）、lint；Vitest按文件forks、单Worker、8GiB运行新测试及原可信就绪记录回归。同功能最多3轮关键验证；方案与实现分开提交，保留用户文件及旧数据，M1-G2全部验收后暂停人工审查。
