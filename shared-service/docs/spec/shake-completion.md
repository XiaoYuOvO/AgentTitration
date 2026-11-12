# 振荡父动作完成提交

## 范围与契约

将[振荡循环](<shake-driver.md>)的 Done 进度接入父动作结果与任务完成。[执行记录](<execution-records.md>)增加 shake_lifecycle_committed，操作使用单成员原生枚举 ShakeLifecycleOperation.Complete，值为 complete。

ShakeCompletionCommitSchema 与 RecordSchema 为闭合对象。关联固定 task_id、action_id、operation_id，保留原请求追踪，去掉原生单元、成员、通信代次和 Pico 编号。input_event_ids 与 settlement_keys 为空，changes 只含已有任务的一个替换。payload 保存 device_id、expected_device_version、now_ms、completion_event_id 和限定为已完成振荡的 action_result。

完成事件身份由应用层注入，写入器将其用作实际记录 event_id；Codec 核对记录头与 payload。完成结果 evidence_ids 保存该身份及末次 RACK 停止事实。生成独立草稿与记录 Schema，旧事件及旧运行数据保持原格式。

## 完成构造

入口验证并复制固定任务、设备与身份，要求 Running、无暂停/取消/在途和 pending，当前固定动作为振荡，进度身份及下标一致，stage=Done/completed=true，cycle_index=cycle_count=固定 cycles，起点已保存且期限为空。

RACK 必须可信停止于固定起点、参考有效、资源版本已知，设备无未决影响；进度中的设备和 RACK 依赖必须等于当前版本。构造不发送命令，也不重建物理依据。

完成结果保留固定起点、循环数及依赖，node_index 增加 1，completed_at 使用本次时间。任务存储版本、task_version、progress_seq 各增加 1，并更新 updated_at。最后动作进入 Succeeded、保存完成进度和 finished_at；否则 action_index 增加 1、progress=null、保持 Running 和空 finished_at。设备、全部库存、预算及完整液路保持原值。

## 私存成功依据与发布

完成不接受客户端替代的成功关联。写入器从私存最近定位索引取得任务及设备快照，要求与当前实体完全相同；对应私存结算必须是 Position/Settle，并来自 Return 阶段的振荡预留。该结算已通过原意图、登记、完整 OK 终态及固定起点规则。单有 Done 形状、成功事实而无结算、推进或查询均不能代替最终回程成功。

从当前私存任务与设备重算整个完成草稿，比较关联、时间、动作结果及替换值。设备版本改变或旧恢复状态不能沿用此前完成候选。原写入队列只在追加与同步成功后发布，失败保留此前 Done/Running。相同提交重试返回原回执；重复完成遵守现有版本与身份冲突规则。

重放通过同一闭合 Codec、成功索引及重算规则。完成事件身份错误或合法哈希下的篡改结果均拒绝，查询保留此前有效前缀。

## 结构与验证

公共契约位于 contracts；应用层提供纯完成草稿入口；持久化层接入具体校验器、私存匹配及重放处理器。[振荡驱动](<shake-driver.md>)在完整往返后调用本入口，核对完成回执与已发布替换值。[正式振荡运行会话](<runtime-shake-service.md>)通过同一驱动接入本入口。

实际模拟 Pico 测试从显式准备和固定次数往返完成开始，验证末次任务成功及非末次动作交接、结果/事件身份和末次事实一致、重复提交、同步前不可见与同步失败保留、篡改结果及缺少最终结算不能完成、完整重放与合法哈希伪造拒绝。共享运行夹具可构造振荡后等待动作；回归原振荡循环和加水生命周期。

执行 npm run typecheck、npm run generate（含构建及新 Schema）、npm run lint；测试按文件运行 node --max-old-space-size=8192 node_modules/vitest/vitest.mjs run <文件> --pool=forks --maxWorkers=1 --execArgv=--max-old-space-size=8192。每功能最多 3 轮关键验证，方案与代码分别提交。
