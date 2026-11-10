# 固定水源取液阀切换

[取排液阀上下文](<../../src/application/actions/water-valve-context.ts>)接入[取液阀规格](<../spec/water-intake-valve.md>)。已发布的 source/valve 通过原阀执行器进入 aspirate/pump。预算、库存和针筒内容保持原值。

## 方向与前提

IntakeValveHandler 和 DispenseValveHandler 采用 TransferDirection 静态完整处理器表。共用上下文核对任务、来源、标定和阀就绪条件。

取液处理器复用 WaterLifecycleContext，核对预算、针筒及可信内容。取液父阶段为 source，位置为绑定固定水源，Z 须已参考并停止在安全高度 0。取液使用固定快照的 intake_us 和 settle_ms，成功父阶段为 aspirate。排液继续使用 dispense_us，并核对原目标位置和深度。

[取排液依赖](<../../src/application/actions/water-transfer-dependencies.ts>)提供 valveDependencyVersions 和 intakeDependencyVersions。取液准备、抬针与切阀共用取液依赖采集。候选复核位置、针筒、阀和液路版本，同时保留来源与库存实体版本。库存可用量由后续实际取液泵预留复核。

## 预留与成功结算

[阀预留](<../../src/application/tasks/water-valve-transition.ts>)使用上下文的 nextStage 构造成功父进度。取液成功为 aspirate/pump，排液成功为 dispense/pump。预留保持当前阶段，并保存任务、设备两实体替换和在途单元。

[阀执行器](<../../src/application/tasks/water-valve-executor.ts>)沿用预留刷盘、派发、登记、观测和结算流程。成功结算从原预留上下文刷新设备、阀与液路依赖，保留来源库存依赖。输出及稳定时长仍由原完整事实核对。

[私存匹配器](<../../src/infrastructure/persistence/business-valve-matching.ts>)从原任务和设备重建预留。写入器与重放复用相同方向决策，并核对完整候选。错误的下一父阶段或丢失来源依赖均无法通过匹配。

## 验证入口

[取液阀测试](<../../tests/application/water-intake-valve.test.ts>)通过[取液模拟夹具](<../../tests/fixtures/water-intake-runtime.ts>)从已提交准备起步。独立模拟 Pico Worker 验证非零抬针和零位移后切阀，核对取液输出、泵阶段及完整日志重放。

拒绝测试覆盖安全高度、旧依赖、错误来源和预算不符。私存与合法哈希重放拒绝错误成功阶段及来源依赖。同步故障分别验证预留前不派发、结算失败保留 source/valve 在途单元和未知输出候选。

首轮关键验证共 9 个文件、119 项测试通过，其中取液阀 6 项。回归覆盖原排液阀候选与执行器、阀提交、取液准备与抬针、排液泵及排液驱动。

类型检查、构建及 101 份 Schema 生成通过。lint 为 0 条错误、81 条复杂度警告。[针筒取液候选](<water-intake-pump.md>)已能构造库存预留和扣减，[三实体持久化](<intake-pump-effect-commit.md>)已接入，取液执行器仍待接入。服务准入保持全等待和单 UV。
