# 设备、任务与库存的状态投影

业务提交用一条权威记录保存涉及的实体替换。任务执行器、设备管理命令和恢复分别准备自己的变更，共用版本、证据与刷盘发布规则。实体契约见[状态投影与业务提交](<../spec/state-projection-commits.md>)。

## 设备事实与投影

设备管理命令将已刷盘的观测交给 `prepareDeviceStateCommit`。`DeviceStateContext` 捕获设备和观测，要求来源与观测通信纪元一致，设备已有纪元时须相符。按观测种类、原生命令和资源选取固定投影器，生成带预期存储版本的设备替换。已知物理值带依据、本次事件 ID 与主机设备状态版本。依据失效时保存旧值、原依据、原事件与原主机版本作为待核实参考值。[投影构造](<../../src/application/device/prepare-device-state.ts>)、[设备状态契约](<../../../contracts/src/device-state-commit.ts>)

`deviceStateMatches` 查找引用的观测和同一服务实例、操作、通信纪元、Pico 请求号的发送意图及登记，核对三者顺序、原查询资源或管理命令参数。有任务占用在途单元时拒绝管理状态提交。匹配器用当时的设备与原始证据重新构造本次设备替换，随后按[提交身份与索引](<journal-storage.md#提交身份与索引>)发布；动作提交另从自己的预留与结算核对依据。[设备事实匹配](<../../src/infrastructure/persistence/business-device-state-matching.ts>)

## 查询、许可与停止

| 观测 | 投影条件与结果 |
|---|---|
| SYSTEM 状态 | 确认已同步且协议状态版本未回退，记录通信纪元、模式及板报告的运动许可。 |
| ENABLE 与 DISARM | ENABLE 核对发送板号、CONFIRMED 状态与递增的系统版本，保存该板本通信纪元的事件编号。DISARM 核对发送版本并记录关闭许可。 |
| HOME Z | 根据当前通信纪元的已验证回零能力和本次组名，核对成功终态中的 Z 参考、逻辑零位及递增的平台版本。随后 STATE Z 补足资源版本和板计数。 |
| ARM 成功终态 | 要求当前为 Unarmed、已知未许可、无未决影响，发送时的协议状态版本等于当前值，终态版本严格递增。更新模式和命令推导的运动许可。 |
| 单资源 STATE | SYRINGE、WATER、UV、X、Y、Z、RACK 分别更新目标资源的版本、参考、位置、板计数与停止依据。报告忙时记录尚未停止；报告空闲时结合原证据及资源版本处理停止状态。 |
| PLATFORM 状态 | 汇总更新平台版本及三轴参考与估计位置。首次取得汇总或平台换版，撤销三轴旧资源版本，并将板计数与停止依据转为待核实。单轴查询补充本次明细。 |
| CAPS | 各资源共用下一页编号检查。运动资源与阀共用已给定上下限的顺序检查，再分别核对步数与速度或微秒脉宽及输出范围。已验证结果保存板报告的能力，未验证结果保留旧值作参考。 |
| 无活动 HALT | 对目标编号 0 的终态，普通观测投影更新控制状态、关闭运动许可、清除板使能依据，并保存 UV 停止依据。`confirm_pump_stop` 还要求成功、完整效果、板依据和两板确认，以同一事件和主机版本更新 SYRINGE、WATER 和 UV 的停止状态。 |

查询、许可与停止各有独立证据。例如针筒位置为零仍需液路依据才能认定针筒为空。原始字段和具体资源的处理分别见[设备状态投影器](<../../src/application/device/prepare-device-state.ts>)、[三泵停止提交](<../../src/application/device/prepare-device-state-operation.ts>)。

## 运维手动运动与液路

MXY 核对发送时的平台版本、请求位移及双 X 和 Y 的确认量，更新 X/Y 与平台版本并清空 X/Y 的旧资源版本。MZ 核对 Z 资源版本，更新 Z 后清空平台版本。RACK 独立更新机架的参考、位置、板计数和停止依据。成功结果按原可信起点与确认位移计算位置；UNKNOWN 将受影响资源转为待核实，关闭运动许可，记录未决操作并进入故障模式。软件推导的位置、板报告的编码器计数使用各自的依据。[运动投影器](<../../src/application/device/prepare-device-state.ts>)

VALVE 核对实际施加脉宽，记录阀版本和输出。管理针筒 PMOVE 同时核对泵及阀版本，按成功终态的请求量、发送量和板增量处理位置。非零运维手动运动使原液体内容及清洗跳过依据失效；零步成功保留既有内容。库存增减由绑定来源的业务结算处理。任务吸液、输送与并行清洗先保存预留，终态按原始事实在同一提交更新涉及的任务、设备和库存。[设备构造](<../../src/application/device/prepare-device-state.ts>)、[预留与原始证据](<journal-storage.md#预留与原始证据>)

## 模拟液路重置

`prepareSimulationLiquidReset` 用于已同步的模拟设备。要求通信纪元匹配、模式空闲、运动许可已知且开启，无未决影响及未完成任务；针筒能力有效、人工参考已知、位置为零且已知停止，阀版本和输出已知，库存无预留或未决影响。提交只替换设备，保留阀信息，以 `simulation_declared` 记录空针筒并引用重置事件。清除末次来源、动作和跳过依据，记录本次外部操作导致的液路失效标记。持久化时核对当前设备、库存、任务及本次通信纪元的重置身份。[模拟重置](<../../src/application/device/prepare-simulation-liquid-reset.ts>)、[持久化核对](<../../src/infrastructure/persistence/business-simulation-liquid-matching.ts>)

## 恢复投影

`RecoveryContext` 把设备原有未决影响与任务在途操作关联，筛选活动任务，并按实体 ID 排序。`prepareSimulationRecovery`按设备、任务、受影响库存的顺序构造一次原子替换。[恢复输入](<../../src/application/recovery/recovery-context.ts>)、[恢复替换](<../../src/application/recovery/prepare-recovery.ts>)

- 设备切回未同步，清空通信纪元、协议与平台版本；参考、位置、停止、许可、能力、阀输出与针筒内容转为未知。此前已知的值和证据作为待核实参考值保留，液路标记恢复所致的失效并记录恢复事件。[设备恢复](<../../src/application/recovery/device-recovery.ts>)
- 受理中、运行中、暂停中和取消中的任务变为 `interrupted`，保留进度、在途单元及预算。已有暂停清除允许操作，滴定关闭当轮 `dose_epoch`。结束时间取恢复时间和原更新时间中的较晚者。[任务恢复](<../../src/application/recovery/entity-recovery.ts>)
- 来源库存存在预留量或关联未决操作时，保留批次和预留，原已知余额及依据成为待核实参考值，当前余额转为未知。其余库存无须替换。恢复记录接续隔离维护后的实际前驱。[库存恢复](<../../src/application/recovery/entity-recovery.ts>)、[恢复交接](<journal-recovery.md#恢复交接>)
