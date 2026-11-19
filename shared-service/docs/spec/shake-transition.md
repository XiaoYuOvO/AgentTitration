# 振荡半程预留与循环进度

## 范围

把[振荡运动核心](<shake-motion.md>)接入[定位两实体提交](<position-effect-commit.md>)，通过同一私存重算和事实索引保存固定起点、往程、停留及回程。遵守[动作行为](<action-behavior.md#振荡>)：一次循环为完整往返，只有有限运动成功终态可以确认运动完成。[循环驱动](<shake-driver.md>)组织固定次数及停留续跑，[父完成提交](<shake-completion.md>)保存动作结果并推进任务。[正式振荡装配](<runtime-shake-service.md>)接入 RACK 准备及单振荡能力。

## 进度与兼容

ShakeProgress 增加可选 origin_steps，值为有符号原语步数或 null。新检查进度使用 null，首次往程预留从当前可信 RACK 位置取得起点，并把同一值写入父进度及单元 next_progress。后续循环保持该值。旧记录缺少字段时仍可读取；只有 Inspect 可建立起点，已经进入运动阶段而缺少起点时不能派发。

cycle_count 必须等于固定动作 cycles，cycle_index 为已确认完整往返数。[Accepted 首次启动](<shake-start.md>)在预留前构造 Running/Inspect 候选，开始状态与本次预留同步发布。任务候选或已有进度必须 Running、无暂停、取消意图或在途单元；当前动作和进度身份必须一致。所有运动依赖设备状态版本及 RACK 资源版本。首次检查允许空依赖，后续阶段须匹配已发布依赖；设备前提和固定两端由运动核心在本次决策前复核。

## 预留与成功

ShakePositionReservation 通过具体阶段类和装配时完整静态表提供 Inspect/Outward 与 Return 候选。定位资源选择器接入 RackMove→RACK；成员为 task/none，液路保持 preserve，requested_steps 为 0。

预留原子替换任务与设备：保存 pending_unit_id/inflight_unit、当前依赖和固定起点，RACK 位置、板计数及停止退为候选，其他字段保持原值。每个半程使用独立 unit_id 和 operation_id。预留不确认运动或增加循环数。

成功结算复核预留结果及[任务管理状态](<service-shake.md#后台执行与原期限继续>)，并使用同实例、同通信代次、同编号及同操作的已刷盘发送意图、登记和完整 OK 终态。期间只有对应在途半程的任务管理字段可变。RACK 结果投影复用管理运动规则，基值来自预留前设备。成功后清除在途单元、增加节点序号，并刷新设备/RACK 依赖。

往程成功进入 Dwell，deadline_at 采用结算 now_ms 加快照 dwell_ms；停留不确认运动。到期后经原 position_advance 只更新任务为 Return、清除 deadline_at 并增加节点序号，设备版本仍须匹配，返回运动核心再次核对可信位置和依赖。尚未到期不能推进；暂停期间不执行推进。

回程成功后 cycle_index 增加 1。仍有循环时进入 Outward；最后一次进入 Done/completed=true。所有半程保持 node_id、固定起点、循环总数及完整液路。父动作结果和任务成功状态由后续驱动接入。

## 原子性、未知与恢复

预留、结算及停留推进沿用原静态工厂、私存重算、同步发布和日志重放。篡改起点、循环数、期限或替换值均不能代替私存结果。UNKNOWN、不完整结果和缺少事实不生成成功结算，保留在途预留及候选；恢复按原规则进入 interrupted 并保留未决影响。

## 结构与验证

公共字段由[进度契约](<../../../contracts/src/action-progress.ts>)维护。应用层新增振荡专用上下文与预留，资源集合通过既有具体选择器扩展，其他定位类型沿用原行为。查询接口保持未支持，振荡停留通过既有 advance 接口进入私存重算。

关键用例验证多循环固定起点、往程/停留/回程阶段、到期前阻断、同版动态前提、起点或期限篡改、UNKNOWN 保留、同步失败、缺少结算的重放、完整重放及原 MXY/MZ 定位回归。旧进度缺字段的读取和活动阶段拒绝纳入主流程兼容验证。

执行 npm run typecheck、npm run generate（含构建和 Schema）、npm run lint；测试使用 node --max-old-space-size=8192 node_modules/vitest/vitest.mjs run <文件> --pool=forks --maxWorkers=1 --execArgv=--max-old-space-size=8192。每功能最多 3 轮关键验证，代码和方案分别提交。
