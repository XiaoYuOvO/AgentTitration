# 滴加排液后的安全抬针

## 范围与受控入口

[实际排液泵](<dropwise-dispense-pump.md>)成功后处于Dispense/lift_after。本入口复用原定位核心，将Z抬到安全高度0，成功后保持Dispense、传输进入Done。已结算份内及累计用量、预算、精确余液和来源库存保持，由[批次收尾](<dropwise-batch-commit.md>)交接；完整串联见[完整滴加驱动](<dropwise-driver.md>)。

DropwiseTargetContext增加createDispenseLift，限定Dispense，确认量等于正选量；原create与createDispense继续要求零确认量。共用捕获仍核对Running、动作身份、无暂停/取消/在途、目标位置身份、固定来源批次及标定。

抬针前当前份可部分送达或恰好送满。将份内和累计已送量各减本次选量，重建泵前进度并用原dropwisePortionMatches核对固定分份；减回值须非负，本次量不得超过该份或总量剩余。唯一预算used_steps等于当前累计已送量，所有reserved_steps为0。非最终满份须携带[泵结算保存的期限](<dropwise-batch-finish.md#范围与计时边界>)；部分份和最终份期限为null。抬针原值保留deadline_at，份下标、份量、批次与固定总量保持。

DropwiseDispenseLiftContext浅继承目标上下文，create只接受LiftAfter，createDone供后续交接核对Done。结构失配抛TransferPositionError。

## 运行前提与内容

液路、内容、针筒位置和停止依据须已知，无未决影响，针筒已停止且资源版本有效，完整intake依赖与当前设备同值。内容来源和批次等于本次传输，体积不超固定容量；允许空、后续份量和分数余液，不再要求覆盖已排出的选量。

未知物理依据返回锁定DeviceUnknown；缺失针筒资源版本返回DeviceNotReady；内容、停止或依赖失配返回普通PreconditionFailed。通信、许可、模式、Z参考/能力/行程和命令参数由原nextTransferPosition复核。

## 定位与结算

复用LiftAfter流程：非零Z生成MZ；Z为0但停止依据未知时生成MZ0；Z为0且已确认停止时生成单任务position_advance，可缺少Z运动版本。非零运动缺版本按原规则暂停，本入口不新增查询。

成功候选增加父node_index，传输进入Done，份内及累计用量、确认量、份下标、份量、批次和预算保持。DropwiseDispenseLiftReservation复用原PositionUnit，两实体预留保存两级pending与完整下一进度，Z退为未知候选；完整成功事实结算后清空在途，刷新取液依赖并保存[管理状态](<service-dropwise.md#后台执行与原期限>)。

prepareDropwiseDispenseLiftAdvance复用原单任务候选；实际抬针只修改任务和设备定位字段，针筒资源、可信内容、液路和来源库存保持。私存预留、结算、零位移推进及日志重放均从原基值经同一工厂重算，不新增Schema或日志事件。

## 工厂、发送与恢复

完整DropwiseStage定位表的Dispense装配新抬针类，Source、Aspirate、Target保持原类；新工厂支持运动和advance，query保持未支持。薄DropwiseDispenseLiftExecutor浅继承PositionExecutor，独立范围限定Dispense/LiftAfter、当前任务版本、动作身份及传输节点。

预留刷盘后才发送，原登记及终态分别持久化。UNKNOWN和同步失败保留此前发布状态、原预算和余液，执行器阻塞；正式恢复中断任务，旧抬针成功候选不能推进恢复后实体。

## 实现与验证

扩展actions/dropwise-target-context.ts的受控已确认捕获；新增actions/dropwise-dispense-lift.ts及tasks中的transition、advance、executor，扩定位工厂与独立范围。沿用原生枚举、浅继承、完整静态表和原定位投影。

纯候选从真实排液成功构造，覆盖两条入口、余液及空内容、第四份部分与满份、MZ和零位移推进及MZ0，核对预算、计量、内容和来源依赖原值；主要拒绝为确认量/份量/预算失配、异批/超容量、未知/未停止/旧依赖、错误身份、UNKNOWN及当前实体变化。

独立模拟Pico从完整检查、取液或直接复用、定位、切阀和实际排液后抬针，核对安全高度、完整重放、计量及库存原值。主要故障覆盖同步前零发送及范围拒绝、两阶段计量/预算/内容/来源依赖篡改在私存与合法哈希重放拒绝、两阶段同步失败、UNKNOWN及正式恢复后拒绝旧成功结算。篡改检查之间沿用PING保活。

先单独提交方案再编码。运行npm run typecheck、npm run generate、npm run lint，Vitest按文件forks、单Worker、8GiB堆上限。回归滴加排液泵、取液抬针和原添加抬针；关键验证最多3轮。保留用户文件和运行数据，正式服务装配见[单滴加运行装配](<runtime-dropwise-service.md>)，M1-G2全验收后暂停人工审查。
