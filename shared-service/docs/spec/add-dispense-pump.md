# 添加首次目标排液泵

## 范围

[目标排液阀](<add-dispense-valve.md>)成功后，添加处于 Dispense/pump。本功能向固定目标管排出本批药品，成功后进入 Dispense/lift_after。[安全抬针](<add-dispense-lift.md>)承接该进度，[批次收尾](<add-batch-finish.md>)及[父动作收尾](<add-completion.md>)承接后续进度。[连续排液驱动](<add-dispense-driver.md>)串联目标定位至抬针。

候选与[泵两实体提交](<pump-effect-commit.md>)共用原 pump 操作。库存已在取液时扣减，排液阶段保持库存原值。服务准入继续由原装配决定。

## 共用泵核心

先提取共用泵核心，再单独提交添加排液功能。原 WaterPumpExecutor 浅继承 PumpExecutor，原 Water 请求类型及状态码保留。PumpExecutionRequest 使用单个动作成员保留身份关联。专用作用域核对当前动作、任务版本及传输节点。

createPumpReservation 使用完整 ActionType 静态表和具体工厂。原加水类保持 WaterPumpReservation，添加再按完整 AddStage 表分派，Dispense 使用 AddDispensePumpReservation。其余类别保持未支持。私存和重放通过同一工厂从原基值重算。

提取原排液命令和位置检查至中立辅助模块。共用两实体构造及成功液量投影使用通用 SyringePumpUnit，保留原针筒事实核对。加水的数量、批次、精确余液及预算规则保持原值。

## 添加上下文

AddTargetContext 新增 createDispense，父阶段限定 Dispense。原 create 继续限定 Target。固定任务、首次批次、目标管、唯一预算及药品内容沿用[共用目标门禁](<add-dispense-valve.md#共用目标上下文>)。

AddDispensePumpContext 要求传输为 Pump。完整设备依赖须匹配上一阶段，捕获的药品来源和库存版本随依赖保留。结构错误使用 WaterPumpError.InvalidState，当前设备或内容不足使用 PreconditionFailed。

当前 selected_steps 等于 batch_steps，confirmed_steps 和 delivered_steps 均为 0。预算 used_steps 为 0，reserved_steps 等于本批量。本批精确名义体积须匹配针筒药品内容，并满足固定容量。

设备须同步、空闲且有运动许可。SYRINGE 须已参考、已知停止且具备版本和运动能力。XYZ 须停止在固定目标管坐标和布局深度。阀输出须等于固定 transfer_valve.dispense_us，阀版本须有效。

## 命令与预留

命令使用原 PMOVE SYRINGE，方向为固定取液方向的反向。速度、期限、位移和行程沿用共用排液参数检查。成员为 task/dispense，目的地为固定目标管，关联本批药品来源、批次及标定。requested_steps 保存带符号脉冲。

预留绑定两级 pending_unit_id 和 inflight_unit。针筒位置、停止、板端计数及内容按原规则退为未知候选。父子阶段保持 Dispense/pump，预算、已送量和确认量保持原值。

## 成功结算与恢复

当前两实体须等于原预留。成功只接受匹配原命令的完整 PMOVE OK/F 终态，事实、派发绑定、带符号脉冲及递增版本沿用原核对。

成功投影从原基值精确扣减本批名义体积。本范围排出本批全部内容，针筒精确余量为 0。内容采用 command_derived，保留原药品来源、证据、上一个完整动作及失效记录。原有效来源依据随液路版本更新。

任务增加 delivered_steps 和父 node_index，子 confirmed_steps 等于本批量，进入 LiftAfter。唯一预算将本批量从 reserved_steps 移入 used_steps。两级在途清空，完整依赖刷新并保留药品库存依据。父动作保持未完成。

同步失败或 UNKNOWN 保留原预留和预算占用，阻止后续发送。正式恢复保留两级在途、预算及未决影响，并拒绝原成功结算。

## 验证

共用泵核心先回归加水候选、持久化、发送及完整驱动。添加候选核对命令方向、药品身份、预算结算、空针筒及完整依赖。关键拒绝覆盖错误目标、阀输出、内容、预算、旧依赖、未完成全部脉冲或 UNKNOWN 事实。

独立模拟 Worker 串联原清洗、来源取液、目标定位及切阀，再执行排液泵。主路径核对 Dispense/lift_after、已送量、预算和库存，并完整重放。两阶段的预算、来源或下一阶段篡改须在私存及合法哈希重放中拒绝。

故障覆盖同步前零发送、结算同步失败及 UNKNOWN。恢复用例保存真实排液预留和成功事实，截留结算。恢复后核对预算、在途及旧结算拒绝。耗时的实时拒绝检查使用原 PING 保活。

运行 `npm run typecheck`、`npm run generate` 和 `npm run lint`。关键测试执行 `node --max-old-space-size=8192 node_modules/vitest/vitest.mjs run <测试文件> --pool=forks --maxWorkers=1 --execArgv=--max-old-space-size=8192`。同一切片最多 3 轮关键验证，方案、重构及添加功能分别提交。
