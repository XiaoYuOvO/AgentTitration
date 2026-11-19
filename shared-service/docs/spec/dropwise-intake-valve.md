# 滴加来源取液阀

## 范围与当前前提

[来源定位](<dropwise-source-position.md>)完成后，滴加处于 Source/valve。本入口使用取排液阀配置，成功后进入 Aspirate/pump；预算、库存、针筒内容与固定分份进度保持原值，由[来源取液泵](<dropwise-intake-pump.md>)承接。完整串联见[完整滴加驱动](<dropwise-driver.md>)。

DropwiseIntakeValveContext 接收当前任务和设备及可选固定定义，消费 DropwiseSourceContext 的冻结捕获。来源上下文继续核对 Running/Source、当前动作身份、完整分份和预算、补取量、零确认量、来源批次标定及唯一来源库存元数据。传输阶段须为 Valve。原 TransferPositionError 映射为 WaterValveError.InvalidState，实时前提不足使用 PreconditionFailed。

同来源同批且不足一个完整脉冲的已知分数余液继续保留，空内容同样允许。完整取液依赖与针筒能力、参考、停止、版本前提沿用来源上下文。

## 切阀条件与参数

设备须同步、空闲、许可已知开启且无未决影响。VALVE 能力和阀版本有效。XYZ 具有有效参考、已知位置和已确认停止依据，实际位置等于固定网格来源及 source.depth_z。固定位置通过原解析器核对。

参数使用 snapshot.actions.transfer_valve.intake_us、settle_ms 和当前阀版本。配置必须存在，取液和排液输出不同。保留来源定位捕获的库存版本，不重新选量；实际泵取液再复核库存。

## 预留与结算

DropwiseIntakeValveReservation 复用原 ValveUnit 及两实体提交流程。预留保存父和传输在途，阀输出及整体液路按原规则标为 operation_unknown，针筒内容保持原值。unit.next_progress 为 Aspirate/pump，父 node_index 增加 1，份下标、份量、份内已送量、累计已送量、批次下标和传输选量及确认量保持原值。

成功结算要求设备等于原预留值，任务等于原预留值或仅包含登记后接受的[管理意图](<service-dropwise.md#后台执行与原期限>)。结算核对原派发身份与 VALVE OK 事实，再按原液路基值核对输出、递增阀版本和稳定时长。结算清空两级在途，刷新取液依赖，同步保存任务状态和液路依据。

## 静态工厂与发送

createValveReservation 的完整 ActionType 表装配滴加工厂，完整 DropwiseStage 表在 Source 使用本取液阀工厂；目标排液阀及后置清洗阀由各自模块负责，完整串联见[完整滴加驱动](<dropwise-driver.md>)。阶段字符串先经静态表守卫收窄，保留具体枚举关联。

ValveAction 增加单个 Dropwise 成员，DropwiseIntakeValveExecutor 浅继承原 ValveExecutor，独立范围核对 Source、当前任务版本、动作身份及传输节点。准备失败普通拒绝，发送后不确定结果保留两级预留并阻塞。

预留、发送意图、登记、观测和结算沿用[原阀提交](<valve-effect-commit.md>)顺序。私存预留和成功结算、日志重放均从原任务、设备和 valve_before 经同一工厂重算，不新增日志事件或格式。

## 结构与验证

新增 application/actions/dropwise-intake-valve-context.ts、application/tasks/dropwise-intake-valve-transition.ts 和 dropwise-intake-valve-executor.ts；仅扩展原阀工厂、执行请求类型与范围。沿用原生枚举、私有受控上下文、具体类静态分派及深冻结，无新增依赖。

纯候选验证空内容与分数余液、两级预留、Aspirate/pump 和完整依赖，覆盖未到来源、未停止、旧依赖、已有完整脉冲、错误配置或阶段，以及错误输出、旧阀版本、稳定时间不足及 UNKNOWN 的结算拒绝。

独立模拟 Pico Worker 经真实 Accepted、检查、准备和完整来源定位后切阀，核对内容、份状态、来源库存、预算原值、完整重放和重复回执。持久化测试覆盖同步前零发送、同步失败冻结、旧版本/节点及其他动作范围拒绝、预留和结算下一阶段或来源依赖篡改在私存及合法哈希重放中拒绝、UNKNOWN 保留预留，以及正式恢复后的旧候选。

运行 npm run typecheck、npm run generate、npm run lint。关键测试位于 tests/application/dropwise-intake-valve.test.ts 和 dropwise-intake-valve-executor.test.ts，按文件运行 `node --max-old-space-size=8192 node_modules/vitest/vitest.mjs run <测试文件> --pool=forks --maxWorkers=1 --execArgv=--max-old-space-size=8192`。回归来源定位及原添加、加水、清洗阀执行器。

先单独提交方案再编码，本功能关键验证从第 1 轮计数，最多 3 轮。保留用户文件与运行数据，正式服务装配见[单滴加运行装配](<runtime-dropwise-service.md>)。
