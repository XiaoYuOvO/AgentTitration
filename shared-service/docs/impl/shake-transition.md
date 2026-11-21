# 振荡固定起点与持久化往返

[振荡预留](<../../src/application/tasks/shake-position-transition.ts>)按[振荡半程规格](<../spec/action-uv-and-shake.md>)把 RACK 往返接入既有定位提交，保存固定起点、停留和循环进度。[进度契约](<../../../contracts/src/action-progress.ts>)的可选 origin_steps 保留旧记录读取能力；Inspect 可建立起点，其他活动阶段缺少起点时拒绝派发。

## 构造与阶段

ShakeTransitionContext 固定并核对当前任务；Accepted 空进度先复用[纯启动候选](<shake-start.md>)，开始状态随本次预留发布。上下文验证当前进度身份、Running、无暂停/取消/在途、固定循环数及循环余量。首次检查从可信位置捕获起点，后续阶段保持该值，并把本次设备交给[运动核心](<shake-motion.md>)核对动态依赖与两端位置。阶段用完整静态表校验并收窄为 ShakeStage。

OutwardHandler 和 ReturnHandler 构造具体半程。预留写入起点、依赖与在途身份，父循环数保持原值。往程成功进入 Dwell，期限为结算时间加快照停留时间。到期后 prepareShakeDwellAdvance 只提交任务的 Return 阶段，并重新核对回程前提。回程成功增加循环数，余下循环回到 Outward，末轮进入 Done。

## 事实、发布与重放

[定位工厂](<../../src/application/tasks/position-reservation.ts>)装配 ShakePositionFactory；[资源选择器](<../../src/application/tasks/position-transition-support.ts>)装配 RackMove→RACK。两实体提交复用既有预留、物理候选、单成员事实关联和成功投影。固定起点保存在父进度和单元 next_progress，平台、完整液路、库存及 node_id 保持原值。

[私存匹配](<../../src/infrastructure/persistence/business-position-matching.ts>)从原预留前基值重建半程，再核对已刷盘意图、登记和 OK 终态。UNKNOWN 或不完整事实保留原预留。停留通过[进度匹配](<../../src/infrastructure/persistence/business-position-advance-matching.ts>)重算，设备版本必须一致。写入同步成功后才发布；重放复用相同构造与匹配。

## 验证与接入

第 2 轮通过 3 个文件、42 项：[振荡持久化](<../../tests/persistence/shake-position.test.ts>)6 项、原[定位提交](<../../tests/persistence/position-effect-commit.test.ts>)28 项、原[振荡核心](<../../tests/application/shake-motion.test.ts>)8 项。覆盖正反方向连续两次完整往返、固定起点、停留期限与到期前拒绝、完整重放、起点/计数篡改、UNKNOWN 冒充成功拒绝、同步失败及旧进度兼容。类型检查、构建和 127 份 Schema 生成通过；lint 为 0 条错误、121 条复杂度警告，比基线增加 1 条。独立只读审查未发现确定缺陷或主流程关键覆盖缺口。

[正式单元派发](<shake-position-executor.md>)已接通模拟 Pico 往返、停留推进和原始 UNKNOWN 保留，[循环驱动](<shake-driver.md>)已串联固定次数及原期限续跑。半程结算的 Done 表示最后回程成功，随后由[父完成提交](<shake-completion.md>)发布动作结果并推进任务。完整驱动已自动调用父完成，[正式运行会话](<runtime-shake-service.md>)已接通 RACK 准备及 CLI/MCP。M1-G2 其余验收继续进行。
