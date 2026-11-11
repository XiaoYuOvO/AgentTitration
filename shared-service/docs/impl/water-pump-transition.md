# 加水排液泵候选与精确结算

[WaterPumpReservation](<../../src/application/tasks/water-pump-transition.ts>)已接入排液阀成功后的针筒预留与成功结算候选，遵守[排液泵规格](<../spec/water-pump-transition.md>)。候选包含任务和设备两实体，成功后进入抬针阶段。[泵两实体提交](<pump-effect-commit.md>)负责私存重算和重放，[泵执行器](<water-pump-executor.md>)负责派发和事实结算。服务准入保持全等待和单 UV。

## 固定任务与本次前提

[WaterPumpContext](<../../src/application/actions/water-pump-context.ts>)通过私有构造保存冻结的任务、设备及已知液路。上下文核对父 dispense、子 pump 进度，解析唯一水源和标定。本批选量、已送量和预算须匹配固定动作。

[共用排液命令](<../../src/application/actions/syringe-dispense-command.ts>)使用 PMOVE SYRINGE，方向与固定取液方向相反。辅助函数复核目标深度、阀输出及版本，再检查针筒参考、能力、位置和行程。速度和期限取固定资源配置。两实体构造及成功液量投影复用[共用提交函数](<../../src/application/tasks/pump-transition-support.ts>)。

余量和名义排液量使用 BigInt 比例计算。结算余量约分，保留非整数纳升。原内容须匹配水源及批次，满足本批用量和针筒容量。

## 预留与成功结算

单元保存原目标管、标定和带符号脉冲。依赖包含三轴、平台、阀、液路及 SYRINGE 版本。预留将两级 pending_unit_id 和 inflight_unit 绑定到原单元，保留本批预算占用及此前已送量。

针筒位置、计数、停止状态和内容退为 operation_unknown，原值保留为候选。阀输出、参考和来源保留。预留只构造替换值，后续写入器负责发布。

[共用针筒运动](<../../src/application/tasks/water-syringe-motion.ts>)负责取排液的物理预留和完整事实核对。结算核对原实例、操作和 Pico 编号。终态须为 PMOVE 的 OK、F，原请求、发送脉冲及板端增量须相同。[设备状态构造](<../../src/application/device/prepare-device-state.ts>)继续核对完整执行和版本推进。

液量从原不透明预留的私有基值重建，扣减本批名义体积。内容证据保留原事件并加入本次终态。原来源、上一个完整动作和失效记录保持原值。有效跳过依据随液路版本更新，已有失效依据保持失效。

任务累计 delivered_steps 和预算 used_steps，等量释放 reserved_steps。子 confirmed_steps 仅确认本批选量，子阶段进入 lift_after。成功后的依赖采用[定位依赖](<transfer-position.md>)结构，可直接构造抬针候选。父动作保持未完成，库存保持原值。

## 验证入口

[排液泵测试](<../../tests/application/water-pump-transition.test.ts>)覆盖预留未知候选、完整成功量、精确余量和累计批次。后续批次从已送 40 步开始，排出 60 步后累计为 100 步。测试分别核对达到总量和仍有剩余的情况。

错误来源、预算和资源前提在准备时拒绝。原实例、通信代次、Pico 编号及回执失配均拒绝结算。出现 UNKNOWN、REJECTED 或执行脉冲失配时，结算保留原预留。

[纯候选夹具](<../../tests/fixtures/water-pump.ts>)从阀成功候选建立泵阶段起点。[模拟运行夹具](<../../tests/fixtures/water-position-runtime.ts>)通过 syringe_position 选项，在初始化前准备实际针筒参考。缺省路径沿用原定位行为。

独立模拟 Pico Worker 连续执行定位、查询、下针、切阀和排液。原终态由真实设备端口及事实策略保存，再用于纯候选结算。结果确认预算和余量，并可构造抬针单元。业务写入器保留此前已发布的两实体。

25 项排液泵候选测试通过，并随[取液候选验证](<water-intake-pump.md#验证入口>)继续回归。取排液共用运动投影，库存与预算由各自候选结算。
