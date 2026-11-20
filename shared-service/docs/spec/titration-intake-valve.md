# 滴定来源取液阀

## 范围及当前条件

[来源定位](<titration-source-position.md>)完成Source/Valve后，使用固定取液阀配置，成功进入Aspirate/Pump。原200000或199999选量、固定视觉会话、项目资源、零目标预算占用、来源库存及针筒内容保持。实际吸液由[来源取液泵](<titration-intake-pump.md>)承接，视觉绑定继续接入，正式能力仍为8类。

TitrationIntakeValveContext消费原TitrationSourceContext，继续校验Running/Source、来源批次和标定、完整库存依赖、固定预算与资源、空窗口及无在途；传输阶段须为Valve。同来源同批不足一个完整脉冲的已知余液允许保留。TransferPositionError在阀边界映射WaterValveError.InvalidState，实时前提不足为PreconditionFailed。

设备同步、Idle、armed可信true，无未决影响；VALVE能力及当前阀版本有效。XYZ参考有效、位置已知且停止确认，实际坐标等于原固定来源和source.depth_z。配置使用snapshot.actions.transfer_valve.intake_us、settle_ms，须存在且取排输出不同；不重新选量。

## 预留及结算

application/actions/titration-intake-valve-context.ts、tasks/titration-intake-valve-transition.ts及titration-intake-valve-executor.ts分别提供受控上下文、TitrationIntakeValveReservation和独立TitrationIntakeValveExecutor。

复用原ValveUnit及两实体Reserve/Settle。预留同时保存父和传输在途，阀输出和整体液路按原规则标为operation_unknown，针筒内容不变。unit.next_progress设TitrationStage.Aspirate/TransferStage.Pump，父node_index加1，选量、confirmed_steps=0、预算、会话、资源包及来源捕获保留。

成功结算按[阀两实体提交](<valve-effect-commit.md#事实关联与成功结算>)核对预留、管理意图、派发身份及完整 VALVE OK 事实。结算验证原阀基值、输出、版本和稳定时间，清空两级在途并刷新完整取液依赖。来源库存元数据和阀变更依据保持原值。暂停或取消按[任务管理规则](<titration-budget-management.md>)一并提交。

## 静态装配及持久化

ValveAction增加单个ActionType.Titrate，请求沿ActionIdentity<Titrate>包含vision_session_id；独立scope匹配Source、当前任务版本、动作身份、传输节点和该会话。Valve工厂的完整TitrationStage表仅Source装配取液阀，其余保持未支持。

私存预留、结算及完整日志重放由同一阀工厂从原任务、设备与valve_before重建。发送严格沿预留刷盘、意图、登记、观测、成功结算顺序，sync失败阻止发送；UNKNOWN或未持久化事实保持两级预留并阻塞。无新增事件、Schema或依赖，不扩大为泵或视觉动作。

## 关键验证

新增tests/fixtures/titration-intake-valve.ts、tests/application/titration-intake-valve.test.ts及titration-intake-valve-executor.test.ts，复用真实来源定位Worker和原阀事实fixture。覆盖空/分数内容的命令与两级预留、原完整成功进入Aspirate/Pump及物理预算原值；主要拒绝为来源位置/停止/依赖/完整脉冲、配置或阶段、错误输出/版本/稳定时间/UNKNOWN。Worker从真实Accepted、Inspect、Intake及定位后切阀，核对固定选量、会话/资源、库存预算、原内容、重复回执与整链重放。覆盖sync前零发送、sync故障、错误版本/节点/会话及其他动作scope、合法结构/哈希篡改拒绝和UNKNOWN保留预留。

主Agent统一运行：

```powershell
npm run typecheck
npm run generate
npm run lint
node --max-old-space-size=8192 node_modules/vitest/vitest.mjs run shared-service/tests/application/titration-intake-valve.test.ts --pool=forks --maxWorkers=1 --execArgv=--max-old-space-size=8192
node --max-old-space-size=8192 node_modules/vitest/vitest.mjs run shared-service/tests/application/titration-intake-valve-executor.test.ts --pool=forks --maxWorkers=1 --execArgv=--max-old-space-size=8192
node --max-old-space-size=8192 node_modules/vitest/vitest.mjs run shared-service/tests/application/titration-source-position-executor.test.ts --pool=forks --maxWorkers=1 --execArgv=--max-old-space-size=8192
node --max-old-space-size=8192 node_modules/vitest/vitest.mjs run shared-service/tests/application/dropwise-intake-valve-executor.test.ts --pool=forks --maxWorkers=1 --execArgv=--max-old-space-size=8192
```

先独立提交方案、原定位边界及导航再编码；同功能首轮计数、最多3轮，第三轮仍失败须暂停协商。保留用户文件和旧数据，M1-G2全部验收后暂停人工审查。用户未决决策：无。
