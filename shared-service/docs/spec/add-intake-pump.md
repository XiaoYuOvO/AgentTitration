# 添加首次网格来源针筒取液

## 范围

[来源取液阀](<add-intake-valve.md>)成功后，添加处于 Aspirate/pump。本功能接通首次网格来源取液的候选、私存重算、原发送流程及重放。成功后父阶段保持 Aspirate，传输进入 lift_after，确认本批全部选定脉冲。[安全抬针](<add-intake-lift.md>)承接本批取液。[来源取液驱动](<add-intake-driver.md>)串联来源定位至抬针，随后由[目标排液驱动](<add-dispense-driver.md>)承接排液。

## 来源与当前前提

AddSourceContext 增加专用 createAspirate 入口。原 create 仍限定 Source，定位和切阀行为保持原值。这两个入口向内部捕获函数传入固定父阶段。捕获函数复用当前批次和固定来源校验。标定、唯一预算及空针筒校验沿用原规则。

AddIntakePumpContext 调用 createAspirate，要求传输为 Pump，选量保持准备时的正整数脉冲。结构错误映射为 WaterPumpError.InvalidState，实时前提不足使用 PreconditionFailed。两级在途、暂停和取消继续为空。

当前设备须同步、空闲、运动许可有效且无未决影响。XYZ 须有有效参考并停止在固定网格来源及动作 depth_z。针筒须已知为空，参考、位置、停止、能力及版本有效。完整父依赖须匹配当前设备，阀输出须等于 transfer_valve.intake_us，阀版本须有效。

## 库存与精确计量

来源库存须唯一、已知、结构有效且无未决影响。实体、来源和批次须匹配，版本须等于前序捕获版本。本阶段不重新选量。可用量按 remaining 减去已有 reserved 计算，须覆盖本批名义体积。

本批体积由 selected_steps 和固定 SYRINGE 标定按有理数精确计算。当前针筒为空，成功内容即为本批体积，须不超过容量。

命令使用 SYRINGE 资源配置的 speed_raw、operation_timeout_ms 和 direction。逻辑正向选量乘以资源方向得到带符号位移。当前位置、终点和单段须符合固定行程。速度和期限须符合配置及 AT1 边界。复用原数值函数和针筒投影。

## 三实体预留与结算

AddIntakePumpReservation 保存原上下文，复用 SyringePumpUnit、reservedSyringeDevice、updatedSyringeTask 及 intakePumpTransition。单元绑定传输子节点，成员为 task/aspirate，去向为 syringe，保存来源、批次及标定。

预留保持 Aspirate/pump，设置父、子在途及 inflight_unit。针筒位置、板计数、停止和内容退为未知候选。来源库存只增加本批 reserved，remaining、累计已送量和目标预算保持原值。

成功结算要求当前三实体仍等于原预留。完整 PMOVE SYRINGE 的请求、发送和板增量须等于原带符号位移，资源版本递增，身份及刷盘回执匹配。

成功扣减 remaining 并释放本次 reserved，保留其他占用。针筒记录本批精确体积及药品来源，last_source 使用固定来源和布局。沿用同来源策略建立 same_source 依据并清除旧失效记录，last_completed_action 保持原值。

成功清空在途，刷新设备和结算后库存依赖。父 node_index 增加 1，传输 confirmed_steps 等于 selected_steps，并进入 LiftAfter。父阶段仍为 Aspirate，预算及 delivered_steps 保持原值。

## 工厂、发送及恢复

createIntakePumpReservation 保留完整 ActionType 表，添加工厂再按完整 AddStage 表分派。PreClean 使用原清洗取液类，Aspirate 使用 AddIntakePumpReservation，其余阶段保持未支持。

AddIntakePumpExecutor 浅继承 IntakePumpExecutor，限定 Aspirate 及传输子节点。来源库存从当前捕获依赖取得，再由专用上下文核对。原清洗及加水入口保持原范围。

三实体匹配器从当前私存和原 intake_before 重算全部替换。发送顺序沿用[取液提交契约](<intake-pump-effect-commit.md>)。完整成功前不扣减库存剩余量，UNKNOWN 和同步失败保留预留及占用并阻塞发送。正式恢复中断任务，保留未决库存并拒绝旧结算。

## 验证

纯候选验证正负资源方向、有理数库存、本批占用释放及完整来源依赖。旧库存、可用量不足、容量不足、错误位置或阀输出阻止预留。非完整执行、UNKNOWN、错误身份及三实体变化阻止成功结算。

独立模拟 Worker 串联清洗、准备、来源定位、切阀及取液，核对精确针筒内容、库存与预算并完整重放。测试在耗时检查前保持通信保活，合法哈希重放放在设备发送完成后。

关键持久化验证覆盖同步前的三实体旧值及零发送。故障验证覆盖结算同步失败和 UNKNOWN。合法哈希伪造库存或确认量仍须拒绝。未结算预留须支持正式恢复，旧结算保持拒绝。回归原取液、添加定位及阀路径。

运行类型检查、构建、Schema 生成及 lint。关键测试按文件执行 Vitest forks、单 Worker 和 8 GiB 堆上限。同一功能最多 3 轮关键验证，方案和代码分别提交。
