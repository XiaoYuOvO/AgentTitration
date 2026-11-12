# 振荡从 Accepted 原子启动

## 范围与发布

为[完整振荡驱动](<shake-driver.md>)补齐服务受理后的 Accepted 空进度入口。启动复用[定位预留](<position-effect-commit.md>)，在首次 RACK reserve 的同一次任务替换中保存 Running、started_at、Inspect 进度、固定起点及在途单元。日志和公开 Schema 沿用原格式，[正式运行会话](<runtime-shake-service.md>)显式装配单振荡。

纯启动候选只在内存中构造，不单独提交开始状态。首个预留追加与同步成功前，查询仍为 Accepted、空进度、空开始时间，设备命令尚未发送。同步失败保留原实体；成功后沿用原半程派发、事实与结算，最终由原父完成入口结束任务或交接后续动作。

## 当前任务与初始候选

两处专用上下文先用 ValidatedTaskDefinition 固定和核对任务，再复用纯 initialShakeTask。已有 Running 进度保持原入口。Accepted 只允许首动作、空进度、空开始及完成时间，无暂停、取消意图和在途单元；当前固定动作必须为 Shake。

候选使用调用方父节点 UUID 和本次合法时间，保持任务存储版本、task_version、progress_seq、预算及固定任务原值。初始进度固定 Inspect、未完成、node_index/cycle_index 为 0、cycle_count 为固定 cycles、空 pending/deadline/origin 和空依赖。开始时间由首次预留时间确定。首次往程仍从当前可信 RACK 位置捕获起点，完整运动门禁和两端行程由原运动核心复核。

驱动专用上下文可使用该候选决策；实际存储状态在原预留中发布。请求仍绑定原 Accepted 的任务版本及动作身份，旧版本或错误动作普通拒绝。候选构造错误沿用定位有限错误，驱动首次入口映射为 InvalidState。

## 父节点身份与私存重建

PositionTransitionInput 的可选 parent_node_id 为 Accepted 振荡预留提供父节点，独立清洗在[首次纯推进](<standalone-clean-start.md>)中复用该字段。PositionExecutor 从本次请求的父节点提供该值；振荡身份范围允许上述首动作与空进度，其余身份与版本仍核对。已有运行中定位入口保持原规则。

私存预留重算从候选在途单元的 node_id 取得父节点，基值继续使用当前私存 Accepted 任务和设备。成功结算重建从原预留单元取得同一身份，使用私存保留的真实预留前基值。重算全部替换值，因此开始时间、起点、父节点或单元的篡改均须与原构造一致。重放复用相同规则，无需先写纯进度记录。

## 验证与后续

实际模拟 Pico 用例验证 Accepted 空进度一次完成完整振荡、开始与首次预留同时发布、开始时间/固定起点及完整重放；同步前仍为 Accepted 且零发送；同步失败保留 Accepted 并阻断；旧请求拒绝；合法哈希下的启动替换值篡改拒绝。

共享运行夹具可直接保存 Accepted，原 Running 默认路径保持。回归完整振荡驱动及原定位提交。执行 npm run typecheck、npm run generate、npm run lint，Vitest 逐文件使用 forks、单 Worker 与 8 GiB 堆上限；同一功能最多 3 轮关键验证。方案和代码分别提交。

[单振荡服务受理](<service-shake.md>)装配工厂、纯预检和原期限等待循环；正式 RACK 准备由[振荡运行会话](<runtime-shake-service.md>)维护。
