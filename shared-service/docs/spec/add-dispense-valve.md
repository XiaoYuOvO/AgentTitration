# 添加首次目标排液阀

## 范围

[目标管定位](<add-target-position.md>)完成下针后，添加处于 Target/valve。本功能接通首次目标排液阀，成功后进入 Dispense/pump。[目标排液泵](<add-dispense-pump.md>)承接实际排液。

阀候选、私存重算及发送复用[阀两实体流程](<valve-effect-commit.md>)。正式服务准入继续由原装配决定。

## 共用目标上下文

先提取 AddTargetContext，再单独提交切阀功能。共用上下文捕获固定定义和当前两实体的冻结副本，核对当前 Target 及固定目标管。当前批次、累计预算及本批预留、药品来源和实时内容沿用[目标定位门禁](<add-target-position.md#固定上下文>)。

共用上下文核对传输位置身份，具体消费者核对阶段。AddTargetPositionContext 浅继承共用上下文，继续只接受 Lift、Move 和 Lower。定位错误、暂停、依赖及查询行为保持原值。原类型导出保留。

AddDispenseValveContext 消费共用上下文，再要求传输为 Valve。结构错误映射为 WaterValveError.InvalidState，实时前提不足映射为 PreconditionFailed。

## 切阀前提

本批药品来源、批次及精确体积须匹配已确认取液量。当前针筒参考、能力、停止及资源版本须有效。完整依赖须匹配本次设备，药品库存依据随原依赖保留。

设备须同步、空闲、运动许可有效且无未决影响。VALVE 能力和阀版本须有效。XYZ 均须具有有效参考、已知位置及已确认停止依据。当前位置须等于固定目标管坐标和布局深度。

命令使用 actions.transfer_valve.dispense_us 和 settle_ms。配置须存在，取液与排液输出须不同。目标排液阀使用通用取排液参数。

## 预留与成功结算

AddDispenseValveReservation 保存切阀前的共用上下文。单元绑定目标传输节点。预留设置两级 pending_unit_id 及 inflight_unit，父阶段保持 Target，子阶段保持 Valve。阀输出和整体液路退为 operation_unknown 候选，针筒内容保持原值。

unit.next_progress 保存 Dispense/pump，父 node_index 增加 1。本批选量、零确认量及预算占用保持原值。

成功结算要求设备等于原预留值，任务等于原预留值或仅包含登记后接受的[管理意图](<service-add.md#后台执行与等待>)。结算核对原派发身份、已保存事实及液路基值，仅接受匹配命令的 VALVE OK 原终态。核对输出、递增阀版本及稳定时长后同步保存任务状态。

结算清空两级在途，刷新完整依赖。药品来源依据、针筒内容、预算及库存保持原值。UNKNOWN 或结算同步失败保留原预留并阻止继续发送。

## 工厂与发送

完整 AddStage 阀工厂为 Target 装配 AddDispenseValveReservation。PreClean 和 Source 保持原具体类，其余阶段保持未支持。

AddDispenseValveExecutor 浅继承 ValveExecutor，范围限定当前 Target、任务版本、动作身份及目标传输节点。原来源和清洗入口保持原范围。

私存和重放通过原工厂重算全部替换值，原 valve_before 提供液路基值。预留刷盘、意图、登记、观测和结算的顺序沿用原阀契约。正式恢复中断任务并保留已预留预算，旧切阀候选不能推进。

## 验证

共用上下文提取后，先回归目标定位候选及独立模拟发送。切阀候选覆盖固定排液参数、目标位置、药品内容和完整依赖。错误输出、旧阀版本、稳定时长不足及 UNKNOWN 阻止成功结算。

独立模拟 Worker 串联原清洗、来源取液和目标下针，再执行排液阀。主路径核对 Dispense/pump、药品内容、已预留预算、库存及完整重放。预留和结算的预算、来源依赖及下一阶段篡改须在私存和合法哈希重放中拒绝。

故障验证覆盖同步前零发送、结算同步失败、UNKNOWN 及恢复后旧候选拒绝。回归来源、清洗及加水阀入口。

验证运行 `npm run typecheck`、`npm run generate` 和 `npm run lint`。关键测试执行 `node --max-old-space-size=8192 node_modules/vitest/vitest.mjs run <测试文件> --pool=forks --maxWorkers=1 --execArgv=--max-old-space-size=8192`。每个切片最多 3 轮关键验证，方案和代码分别提交。
