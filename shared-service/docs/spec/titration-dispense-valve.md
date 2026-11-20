# 滴定目标排液阀

## 范围及视觉交接

承接[目标定位](<titration-target-position.md>)的Target/Valve，使用固定排液输出完成切阀。完整成功后父进入Vision，传输进入Done，表示首次机械准备完成。selected_steps=confirmed_steps=0、目标预算零已用/预留、固定会话和项目资源保持；dose_epoch、active_segment及补取/结论仍为空。视觉绑定与就绪窗口由后续入口发布，切阀本身不开放加液窗口，也不创建泵单元，遵守[视觉协作](<../../../docs/spec/vision-collaboration.md#上下文与就绪>)。

TitrationDispenseValveContext消费actions/TitrationTargetContext的受控捕获，复核Running/Target、动作身份、完整固定初值预算和项目资源、零传输选量、来源批次标定、完整设备依赖和空/唯一来源捕获。内容须至少有一个完整标定脉冲，同来源同批且容量内。传输阶段须为Valve；TransferPositionError映射WaterValveError.InvalidState，实时前提不足为PreconditionFailed。

## 参数和运行前提

设备同步、Idle、运动许可已知开启，无未决影响；VALVE能力及阀版本有效。针筒参考、能力、停止、位置、版本及内容沿用原目标上下文。XYZ均有有效参考、已知位置和确认停止依据，实际位于固定target_tube的坐标及布局深度。

命令使用snapshot.actions.transfer_valve.dispense_us、settle_ms和当前阀版本，配置须存在且取排输出不同。本次不重新选择体积或来源库存，内容、针筒资源及库存原值保持。

## 两实体预留与结算

TitrationDispenseValveReservation复用原ValveUnit和Reserve/Settle。预留保存父子pending及inflight_unit，父仍为Target、传输仍为Valve；阀输出及整体液路退为operation_unknown，针筒内容保持。unit.next_progress保存Vision/Done，父node_index加1、两级pending清空，零选量、零预算、固定会话、空视觉字段及完整项目资源保持。

成功结算按[阀两实体提交](<valve-effect-commit.md#事实关联与成功结算>)核对预留、管理意图、派发身份及完整 VALVE OK 事实。结算验证原阀基值、输出、版本和稳定时间，清空两级在途并刷新完整取液依赖。首次传输进入 `Vision/Done`，补取进入 `Refill/Done`。内容、预算和库存保持原值。暂停或取消按[任务管理规则](<titration-budget-management.md>)一并提交。

## 静态装配、发送与恢复

完整TitrationStage阀工厂仅新增Target排液类，Source仍为取液阀；Vision等其他阶段保持未支持。TitrationDispenseValveExecutor浅继承ValveExecutor，独立范围匹配Target、当前任务版本、动作身份、传输节点及vision_session_id。ValveAction已支持Titrate，无需扩大请求类型或Schema。

私存预留、成功结算及重放仍经同一阀工厂从当前实体和原valve_before重算。预留刷盘后才发送，意图、登记、原观测及结算沿原因果顺序持久化；同步失败保留已发布状态，UNKNOWN保留原两级预留与内容库存并阻塞。正式恢复中断任务并保留原内容候选、零预算占用，旧切阀候选拒绝。

## 代码与关键验证

新增actions/titration-dispense-valve-context.ts、tasks/titration-dispense-valve-transition.ts和titration-dispense-valve-executor.ts，仅扩展原阀工厂及scope。复用原生枚举、受控上下文、浅继承及深冻结，无新事件或依赖。

新增tests/fixtures/titration-dispense-valve.ts及tests/application/titration-dispense-valve.test.ts、titration-dispense-valve-executor.test.ts，重点验证：

- 直接可信余液及完整取液抬针两入口经真实目标定位后切阀，原排液输出、两级预留及Vision/Done交接；零选量预算、固定会话资源和空窗口/段，内容、针筒资源及来源库存原值，完整重放和幂等回执。
- 未到目标/未停止、内容不足或旧依赖、预算或视觉字段错误、缺失/相同输出配置或错误阶段拒绝；错误输出/旧版本/稳定不足/UNKNOWN及实体改变拒绝成功结算。
- 同步前零发送，错误version/node/vision及来源/Add/Dropwise scope拒绝；合法Schema/哈希篡改下一阶段/预算/会话/窗口/来源依赖在私存和重放拒绝；同步故障、UNKNOWN及恢复后旧候选拒绝。

主Agent统一运行npm run typecheck、npm run generate（含构建）、npm run lint；Vitest按文件forks、单Worker、8GiB堆上限运行新两份测试、titration-target-position-executor.test.ts及dropwise-dispense-valve-executor.test.ts。先独立提交完整方案再编码，同功能最多3轮关键验证。保留用户文件和旧数据，M1-G2全验收后暂停人工审查。用户待决事项：无。
