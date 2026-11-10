# 固定水源针筒取液候选

[WaterIntakePumpReservation](<../../src/application/tasks/water-intake-pump-transition.ts>)按[针筒取液规格](<../spec/water-intake-pump.md>)构造三实体候选。预留增加来源库存占用，完整成功后扣库存并增加针筒余量。目标管预算与累计已送量保持原值。

## 本次受控前提

[取液泵上下文](<../../src/application/tasks/water-intake-pump-context.ts>)复用 WaterLifecycleContext，核对固定任务、预算和针筒状态。入口限定 aspirate/pump，要求同一来源、批次和标定，选量等于本批脉冲。

上下文从当前库存选取唯一来源，核对已知性及库存依赖版本。当前库存扣除已有占用后须覆盖本批名义量。精确内容增加后须满足容量，取液阀输出和安全高度须有效。

PMOVE 沿固定取液方向执行，核对单段上限及运动终点。速度和超时继续受固定资源配置约束。输入、数量和命令均保存独立冻结副本。

## 共用运动与数值

[针筒运动共用函数](<../../src/application/tasks/water-syringe-motion.ts>)以泛型保留具体父进度。取排液共用物理预留、原终态核对及设备投影，三实体装配统一校验任务、设备和库存。原加水类型导出保持原值，业务量分别结算。

[数值函数](<../../src/domain/numeric.ts>)提供 adjustVolumeNl，完成比例量加减和约分。UV 保留 adjustUvVolume 入口及原错误类型，内部复用同一算术。取液数量检查继续返回泵前提错误。

## 三实体状态

预留保持 aspirate/pump，保存完整设备单元及两级在途身份。来源库存只增加 reserved。针筒位置、板计数、停止状态和内容保存为未知候选，库存 remaining 保持原值。

结算要求三个实体均与预留同值。完整成功事实确认原带符号位移后，候选扣减库存 remaining，释放本次 reserved，并增加同量针筒内容。内容与库存引用本次终态，来源及批次取固定水源。

液路更新 last_source 和布局，建立 same_source 依据，清除旧失效记录。last_completed_action 保持原值。任务进入 aspirate/done，只确认本批脉冲，保持父动作未完成和全部目标预算。依赖保存结算后的库存及设备版本。

## 验证入口

[取液泵测试](<../../tests/application/water-intake-pump.test.ts>)从[取液纯候选夹具](<../../tests/fixtures/water-intake-pump.ts>)建立起点。测试覆盖三实体预留、精确分数库存和正负运动方向。后续批次验证非零累计已送量及目标预算保持原值。

拒绝测试覆盖来源批次失配、旧库存和运动前提。事实核对验证请求量、完整影响及资源版本推进；同版本篡改任一实体内容均拒绝结算。独立模拟 Pico Worker 验证取液阀后的实际针筒运动，并以原终态构造成功候选。

首轮关键验证共 10 个文件、186 项测试通过，其中取液候选 11 项。回归覆盖排液候选、泵提交与执行器，并包含排液驱动、生命周期提交及真实文件 UV 路径。数值规则的 68 项测试通过。

候选已接入[三实体日志提交](<intake-pump-effect-commit.md>)，由写入器从私存重算并在刷盘后发布。提交、重放与恢复的验证结果见[提交说明](<intake-pump-effect-commit.md#验证入口>)。[取液执行器](<water-intake-pump-executor.md>)已接入预留、派发和事实结算。[完整加水驱动](<water-driver.md>)组织批次并提交父完成。服务准入见[单加水受理](<service-water.md>)。针筒及三实体共同函数的 3 个文件、52 项兼容回归通过，覆盖取排液候选及取液持久化。类型检查与构建通过，lint 为 0 条错误、93 条复杂度警告。
