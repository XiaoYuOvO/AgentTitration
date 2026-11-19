# 加水目标定位的预留与成功结算候选

## 范围

加水目标定位复用[定位阶段决策](<transfer-position.md>)，把子进度装入完整 DeviceUnit，并构造任务与设备的两实体候选。候选通过[定位两实体提交](<position-effect-commit.md>)接入写入器。候选构造和持久化成功分别确认，命令派发由后续编排接入。

定位覆盖 WaterStage.Target 中的 lift、move、lower，以及 WaterStage.Dispense 中的 lift_after。[固定水源取液](<water-intake-lift.md>)使用 WaterStage.Source 的 lift，成功后进入 valve。已登记的运动按[加水设备单元边界](<service-water.md#加水设备单元边界>)处理暂停和取消。

## 输入与身份

WaterPositionReservation.create 接收 ActionContext 与可选固定任务定义。任务须处于 running，pause、inflight_unit 为空，cancel_intent=false。当前固定动作与父进度均为 water，动作身份、下标和计划修订必须匹配。父、子 pending_unit_id 均为空。

dispense 子进度的位置须为固定动作的 target_tube。aspirate 子进度只接受固定水源的安全抬针，使用取液准备保存的来源及库存依赖。两种方向的来源均为快照 bindings.valve_water 对应的唯一活跃容器，批次及针筒标定身份匹配。来源、确认量、预算和液路不因定位而变化。lift_after 还要求本次选定脉冲已全部确认。

定位构造器消费 unit_id 和 operation_id，两个身份均为有效 UUID。共享动作上下文可继续传入，暂停身份由动作入口使用。初次父依赖为空时可建立定位依赖；已有定位依赖时继续严格复核。定位结果必须为 Device 候选。用于确认停止的零步运动仍建立预留。advance 和 pause 均不创建在途单元。

## 预留候选

DeviceUnit 保存实际 MXY/MZ、原子进度节点、计划修订及本次依赖。唯一成员为 task 来源的 none 影响，液路为 preserve，去向为 none。unit.next_progress 保存成功后的完整加水父进度，父 node_index 增加 1。

预留保留当前阶段，将父、子 pending_unit_id 设为本次 unit_id，并保存 inflight_unit。任务存储版本、task_version、progress_seq 各增加 1，updated_at 使用输入时间。

设备存储版本和 device_state_version 各增加 1。参与轴的位置、板计数及停止依据退为 operation_unknown 候选，已有未知项保留。参考、资源版本、平台版本、许可、模式、能力及未参与资源保持原值。预留不表示设备已经开始执行。

## 成功结算候选

预留对象保存固定输入和完整预留候选。结算时，当前设备须等于预留替换值。当前任务须等于预留替换值，或仅包含已受理的暂停或取消意图。派发绑定的操作与单元须匹配，通信代次保持原值。事实与回执 event_id 相同，原实例、原通信代次、观察代次、操作和 Pico 编号全部匹配。

结果只接受对应操作的 OK 完整终态，并核对原请求位移及版本。位置计算使用预留前保存的基值，复用[管理运动投影](<platform-motion-commit.md>)的计量、版本及依据规则。原始预留不作为成功运动依据。调用方提供本次结算 commit_id，纯投影不分配身份或写日志。

成功后清空在途和两级 pending_unit_id，采用 unit.next_progress，并按结算设备刷新依赖。排液刷新定位依赖。取液另保留原来源和库存依赖，并核对针筒、阀及液路版本。结算同步保存 running、paused 或 cancelled，取消时记录结束时间。任务和设备版本各增加 1，时间使用当前输入。预算、液路、库存、父动作阶段及已确认脉冲保持原值。父动作完成由驱动另行提交。

UNKNOWN、拒绝、不完整结果、错误身份或已变化预留均拒绝结算。预留候选保持原值，不能继续下一阶段。调用方须刷盘预留、发送意图、登记和观测。写入器按[定位提交规格](<position-effect-commit.md>)从私存事实核对顺序及重算。

## 代码与验证

应用任务层提供 WaterPositionReservation 及只读候选。定位依赖采集从已有定位上下文抽出并复用，原决策结果保持原值。输出通过 DeviceUnit、任务和设备 Schema 校验。

关键验证覆盖 MZ/MXY 的完整父进度、两级在途标记、预留未知候选与成功累计。已确认停止的零位移推进不建立预留。错误任务、来源、目标、派发与事实拒绝。UNKNOWN 或陈旧预留保持原候选。来源库存、预算及整个液路保持原值，输入与输出独立只读。

验证使用 `npm run typecheck`、`npm run lint`、`npm run generate`。关键测试使用 `node --max-old-space-size=8192 node_modules/vitest/vitest.mjs run <测试文件> --pool=forks --maxWorkers=1`，回归定位决策、UV 预留及设备投影。每项功能最多 3 轮关键验证，方案与代码分别提交。
