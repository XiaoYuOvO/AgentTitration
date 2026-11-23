# 启动、等待、振荡与 UV

## 启动检查

启动占计划首项。驱动从固定计划收集后续动作所需资源，按快照确定所属控制板。只有启动和等待时，任务通过检查后直接交接。设备存在未决影响或处于 HOLD、FAULT 时，任务保留锁定暂停。[需求资源计算](../../src/domain/startup-resources.ts) · [启动检查](../../src/application/actions/basic/startup-inspection.ts) · [启动规格](../spec/action-start-and-wait.md)

## 运动许可

需要平台运动时，启动先补齐可查询的状态。平台版本缺失时先查询 STATE PLATFORM，提交后重读设备，再按 X、Y、Z 顺序查询必需且缺少资源版本或板端计数依据的轴。单轴查询以当前通信纪元和可信参考为前提。每次查询通过启动预留、登记、事实和结算验证目标与回执；一次启动尝试对同一持续缺失的状态只查询一次，仍未就绪时进入原有检查和暂停流程。恢复时按当前设备重新判定。

`startupNextCommand` 每次从当前设备状态选择一个准备命令。同一通信纪元已确认使能的板直接复用。缺少使能依据时，驱动先关闭已有运动许可，再按 B1、B2 顺序使能本任务需要的板。已有可信参考、逻辑位置、板端计数和资源版本时保留原值。模拟 Z 轴缺参考且满足配置与实时 CAPS 条件时，先取得 ARM 运动许可，再执行 HOME 和 STATE Z。缺少人工参考的其他资源使任务进入普通暂停。恢复请求复核权威设备状态，取得可信参考后从同一启动动作继续。[命令选择](../../src/application/actions/basic/startup-preparation.ts) · [任务控制](../../src/application/tasks/actions/startup-task-control.ts)

每个命令各有任务在途单元、发送意图、协议登记与终态。预留和结算分别更新任务与设备版本。HOME 预留使 Z 轴位置和平台版本待核实，成功终态更新平台版本、逻辑零位与参考。随后 STATE Z 提供资源版本和独立板端计数。最终检视复核当前许可及各项依赖版本，成功后保存动作结果并交接。[启动驱动](../../src/application/tasks/actions/startup-driver.ts) · [预留与结算](../../src/application/tasks/actions/startup-arm-transition.ts) · [日志重放](../../src/infrastructure/persistence/business-startup-lifecycle-ledger.ts)

## 等待

`ServiceWaitRun` 绑定动作下标，`LocalTaskRunner` 通过细粒度决策表计算本次转移。首次推进持久化绝对截止时间。驱动按剩余时间休眠。暂停、恢复、取消通过串行任务提交生效并唤醒等待，恢复时用当前时间重新计算余时。到期后写入动作结果，驱动读到下一动作下标或终态即退出。[等待驱动](../../src/application/service-wait-run.ts) · [本地任务转移](../../src/application/tasks/actions/local-task-transition.ts)

## 振荡

启动检查记录 RACK 的可信起点。往程目标为起点加固定带方向半程，回程目标为该起点。运动决策按目标与当前位置之差生成有限运动，并检查参考、行程、停止依据和依赖版本。阶段表分别推进往程、停留、回程及完成。每次运动按匹配终态结算，停留记录绝对截止时间。完成规定次数的往返后，动作结果保留起点、往返进度和设备依据。[振荡运动决策](../../src/application/actions/basic/shake-motion.ts) · [阶段驱动](../../src/application/tasks/actions/shake-driver.ts) · [振荡与 UV 规格](../spec/action-uv-and-shake.md)

## UV

UV 使用独立泵及固定液源。`reserveUvTask` 按当前动作编号和下标选取预算，将固定标定换算出的整数脉冲与库存、泵位置及能力一并核对。执行器先预留任务、设备所需状态及库存，再发送 `PMOVE UV`。匹配的成功终态确认泵位置、已用脉冲与库存扣减，结算释放相应预留并写入动作结果。缺少明确执行依据时保留占用，交给故障处理。[UV 预留](../../src/application/tasks/actions/uv-task-reserve.ts) · [UV 结算](../../src/application/tasks/actions/uv-task-settle.ts) · [故障暂停](../../src/application/tasks/actions/uv-fault-pause.ts)
