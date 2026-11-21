# 启动、等待、振荡与 UV

## 启动检查

`StartupInspectionContext` 从固定计划计算后续动作需要的资源，以固定顺序去重，并保存到启动进度。驱动复用可信参考，检查所需板卡、坐标和资源状态。存在未决设备影响时提交锁定暂停。资源未就绪时提交普通暂停。就绪则记录完成进度和本次依赖版本。启动位于计划首项，可省略。[需求资源计算](../../src/domain/startup-resources.ts) · [启动检查](../../src/application/actions/startup-inspection.ts) · [启动规格](../spec/action-start-and-wait.md)

## 运动许可

准备条件满足且需要 ARM 时，`StartupDriver.executeArm` 创建独立单元和预留、结算编号。`StartupArmExecutor` 执行 ARM 事务，成功后在同次结算中确认任务进度与设备运动许可。驱动重读任务，处理已生效的暂停或取消，再返回检查阶段。ARM 完成与启动动作完成各有对应的证据。[启动驱动](../../src/application/tasks/actions/startup-driver.ts) · [ARM 执行器](../../src/application/tasks/actions/startup-arm-executor.ts)

## 等待

`ServiceWaitRun` 绑定动作下标，`LocalTaskRunner` 通过细粒度决策表计算本次转移。首次推进持久化绝对截止时间。驱动按剩余时间休眠。暂停、恢复、取消通过串行任务提交生效并唤醒等待，恢复时用当前时间重新计算余时。到期后写入动作结果，驱动读到下一动作下标或终态即退出。[等待驱动](../../src/application/service-wait-run.ts) · [本地任务转移](../../src/application/tasks/actions/local-task-transition.ts)

## 振荡

启动检查记录 RACK 的可信起点。往程目标为起点加固定带方向半程，回程目标为该起点。运动决策按目标与当前位置之差生成有限运动，并检查参考、行程、停止依据和依赖版本。阶段表分别推进往程、停留、回程及完成。每次运动按匹配终态结算，停留记录绝对截止时间。完成规定次数的往返后，动作结果保留起点、往返进度和设备依据。[振荡运动决策](../../src/application/actions/shake-motion.ts) · [阶段驱动](../../src/application/tasks/actions/shake-driver.ts) · [振荡与 UV 规格](../spec/action-uv-and-shake.md)

## UV

UV 使用独立泵及固定液源。`reserveUvTask` 按当前动作编号和下标选取预算，将固定标定换算出的整数脉冲与库存、泵位置及能力一并核对。执行器先预留任务、设备所需状态及库存，再发送 `PMOVE UV`。匹配的成功终态确认泵位置、已用脉冲与库存扣减，结算释放相应预留并写入动作结果。缺少明确执行依据时保留占用，交给故障处理。[UV 预留](../../src/application/tasks/actions/uv-task-reserve.ts) · [UV 结算](../../src/application/tasks/actions/uv-task-settle.ts) · [故障暂停](../../src/application/tasks/actions/uv-fault-pause.ts)
