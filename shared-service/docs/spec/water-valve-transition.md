# 加水取排液阀的预留与成功结算候选

## 目标与范围

本功能承接加水取排液的 valve 子阶段，构造 VALVE 单元及任务、设备两实体候选。排液承接目标下针，成功后进入排液泵阶段。[固定水源取液阀](<water-intake-valve.md>)承接安全抬针，成功后进入取液泵阶段。动作遵守[加水行为](<action-behavior.md#加水>)及[液路影响](<liquid-path-state.md#原语影响分类>)。

候选通过[阀两实体提交](<valve-effect-commit.md>)接入私存重算与业务提交，[阀执行器](<water-valve-executor.md>)负责命令派发和事实结算。服务准入保持全等待和单 UV。

## 固定阀参数

SimulationActions 增加可选 transfer_valve，保存 intake_us、dispense_us 和 settle_ms。输出范围为 500 至 2500 µs，取液与排液输出须不同，稳定时长为 0 至 60000 ms。新模拟快照固定为 500 µs、1500 µs 和 500 ms，全部参与内容哈希。

旧快照可省略该对象，保持原结构和哈希。阀候选要求固定快照提供该对象。排液使用 dispense_us，取液使用 intake_us，稳定时长均使用 settle_ms。固定参数来自任务快照。结构及语义检查保持分层。

## 受控上下文

WaterValveContext 从固定任务、当前设备及决策时间建立只读上下文。任务须 running，pause、inflight_unit 为空，cancel_intent=false。当前动作、父进度和身份均为 water，子阶段为 valve，父子 pending_unit_id 为空。

来源须为快照 valve_water 的唯一活跃固定来源，批次及针筒标定身份匹配。选定脉冲为正，确认脉冲为 0。取排液按 TransferDirection 使用完整静态处理器表。

排液的父阶段为 target，子方向为 dispense，目标为固定动作 target_tube。父依赖须等于当前定位依赖。X、Y、Z 的参考和停止状态须有效，已知位置须等于固定目标位置及深度。

取液的父阶段为 source，子方向为 aspirate，位置为绑定固定水源。预算、针筒状态、来源及库存依赖、安全高度遵守[取液阀规格](<water-intake-valve.md>)。

设备须通信同步、通信代次已知、IDLE、运动许可已知有效，无未决影响。阀能力须已知有效，阀版本须已知。上下文产生具体 VALVE 命令及本次依赖。排液依赖包含当前位置、阀及液路版本；取液另保留针筒、来源和库存依赖。固定数据只在边界校验，单次决策前复核实时前提。

## 预留候选

WaterValveReservation.create 读取预分配的 unit_id、operation_id，保存冻结的原任务、设备和具体单元。单元使用原子子节点和当前计划修订。唯一成员为 task 来源的 valve 影响，脉冲为 0，目的地为 none，液路影响为 update。

unit.next_progress 的子阶段为 pump；排液父阶段为 dispense，取液父阶段为 aspirate。父 node_index 增加 1。预留保留当前阶段，将父子 pending_unit_id 及 inflight_unit 设为本单元。任务存储版本、task_version、progress_seq 各增加 1。

设备存储版本、device_state_version 和 liquid_path.version 各增加 1。输出退为 operation_unknown，保留原已知值为候选。液路整体为 unknown，针筒内容、旧阀版本及来源事实保留。预留不表示输出已执行。

预算、库存、资源位置、协议版本、许可及能力保持原值。候选不写日志或发送命令。

## 成功结算候选

结算要求设备仍等于原预留替换值。任务须等于原预留替换值，或仅包含[登记后受理的暂停或取消意图](<service-water.md#加水设备单元边界>)。派发单元、操作、实例、原及观察通信代次、Pico 编号须匹配，事实事件身份须等于刷盘回执。只接受 VALVE 的 OK、F、OUTPUT 完整终态。

终态 applied_us 须等于命令输出，阀版本须大于原请求版本，settle_elapsed_ms 不少于规定稳定时长。输出及版本投影复用既有管理阀结果校验，内部结算按任务液路规则保留来源依据。

成功后清空在途和父子 pending_unit_id，采用 unit.next_progress，并按取排液方向刷新依赖。取液保留来源和库存依赖。任务保存为 running、paused 或 cancelled，取消时记录结束时间。任务、设备及液路版本均增加 1。输出保存为 command_derived，引用本终态事件。针筒内容已知时液路为 known，否则保留 unknown。取液和排液泵继续复核液路与资源。

内部阀切换保留 last_source、last_completed_action 和原 invalidated_by。原有效 skip_basis 随液路版本更新，已有失效依据保持失效。预算、库存、针筒内容、确认脉冲及资源位置保持原值，不确认排液或完成动作。

UNKNOWN、拒绝、未完成、错误身份或陈旧预留均拒绝结算，原候选保持不变。候选构造不证明已持久化；写入器与重放按[阀提交规格](<valve-effect-commit.md>)核对私存事实并重算。

## 代码与验证

应用动作层保存阀专用上下文，应用任务层保存不透明预留和两实体候选。具体命令保持 NativeOperation.Valve 与参数关联。任务、设备及 DeviceUnit 输出通过现有 Schema 校验。

关键测试覆盖阀预留、成功输出、父子进度和冻结副本；核对预算、库存及针筒内容不变。错误位置、旧依赖、缺少许可或固定阀参数时拒绝准备。错误请求、身份、UNKNOWN 及陈旧实体拒绝结算。

快照测试覆盖新参数、原内容哈希、旧快照省略及参数错误。回归定位候选、零位移、快照校验和单 UV 主路径。

验证使用 `npm run typecheck`、`npm run lint` 和 `npm run generate`。关键测试按文件执行 `node --max-old-space-size=8192 node_modules/vitest/vitest.mjs run <测试文件> --pool=forks --maxWorkers=1`。每轮关键验证计数，同一功能最多 3 轮。方案与代码分别提交。
