# 滴加目标排液阀

## 范围与当前前提

[目标定位](<dropwise-target-position.md>)完成后，滴加处于Target/valve。本入口使用固定取排液配置的排液输出，完整成功后进入Dispense/pump。本次只切阀，针筒内容、份进度、目标预算预留及来源库存保持原值；[实际排液泵](<dropwise-dispense-pump.md>)承接份内选量与用量结算。

DropwiseDispenseValveContext消费actions/DropwiseTargetContext，继续核对当前Running/Target、动作身份、固定分份、当前份内选量、零确认量、唯一目标预算与完整依赖、来源及批次和标定。内容至少覆盖本次名义排液量，允许包含后续份量及分数余液。

传输阶段须为Valve。结构错误映射为WaterValveError.InvalidState，运行前提不足使用PreconditionFailed。

## 切阀参数和位置

设备须同步、空闲、运动许可已知开启，无未决影响，VALVE能力与阀版本有效。针筒参考、能力、停止、位置及版本沿用共用目标上下文。完整intake依赖与当前设备同值，保留空或唯一来源捕获。

XYZ均须有有效参考、已知位置和确认停止依据，当前位置等于固定target_tube的坐标与布局深度。命令使用snapshot.actions.transfer_valve.dispense_us、settle_ms和当前阀版本；配置须存在，取液与排液输出须不同。

## 预留和成功结算

DropwiseDispenseValveReservation复用ValveUnit及原两实体流程。预留保存父子在途和inflight_unit，父保持Target、传输保持Valve；阀输出和整体液路按原规则退为operation_unknown，针筒内容保持原值。

unit.next_progress保存Dispense/pump，父node_index加1。本次选量、零确认量、份下标、份量、份内和累计已送量、批次及目标预算保持原值。

成功结算要求设备等于原预留值，任务等于原预留值或仅包含登记后接受的[管理意图](<service-dropwise.md#后台执行与原期限>)。结算核对派发身份和 VALVE OK 事实，再按原液路基值核对输出、递增阀版本和稳定时长。结算清空两级在途，刷新取液依赖并保存任务状态。

## 工厂、发送和恢复

原完整DropwiseStage阀工厂为Target装配新排液类，Source仍为取液阀，其余保持原语义。DropwiseDispenseValveExecutor浅继承ValveExecutor，独立范围核对Target、当前任务版本、动作身份及目标传输节点。

私存预留、成功结算与日志重放从当前实体及原valve_before经同一工厂重算。预留刷盘后才发送，原登记及终态分别保存；UNKNOWN及同步失败保留此前发布值和预算，占用在途时阻塞继续发送。正式恢复中断任务并保留已预留目标预算，旧切阀候选不能推进。

## 实现与验证

新增actions/dropwise-dispense-valve-context.ts、tasks/dropwise-dispense-valve-transition.ts和dropwise-dispense-valve-executor.ts，仅扩原阀工厂及范围，沿用原生枚举、具体类静态完整分派、受控上下文与深冻结，无新增日志事件或依赖。

纯候选从目标下针成功构造，验证直接复用与完整补取两入口、内容大于选量及分数余液、第四份非零进度、两级预留和Dispense/pump交接。主要拒绝路径为未到位或未停止、内容不足/旧依赖/预算错误、缺失或相同输出配置及错误阶段、错误输出/旧版本/非负但不足的稳定时长/UNKNOWN，以及捕获隔离与当前实体变化。

独立模拟Pico从真实检查、目标准备及目标定位，或完整来源补取抬针后定位开始切阀。验证实际排液输出、内容预算份状态库存原值、完整重放及回执幂等。关键持久化覆盖同步前零发送、旧版本/父节点/来源及添加范围拒绝、预留和结算的份状态/预算/下一阶段/来源依赖篡改在私存与合法哈希重放拒绝、两阶段同步失败、UNKNOWN及恢复后拒绝旧候选。

先单独提交方案再编码，关键验证从第1轮最多3轮。运行npm run typecheck、npm run generate、npm run lint，Vitest按文件forks、单Worker、8GiB堆上限；回归滴加目标定位、来源阀和原添加/加水阀。保留用户文件和运行数据，正式服务装配见[单滴加运行装配](<runtime-dropwise-service.md>)；M1-G2全部验收后暂停供第二轮人工审查。
