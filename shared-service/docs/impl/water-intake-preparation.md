# 固定水源取液批次准备

[取液准备候选](<../../src/application/tasks/water-intake-preparation.ts>)按[取液准备规格](<../spec/water-intake-preparation.md>)生成 source/lift 进度。候选只替换任务，[生命周期提交](<water-lifecycle-commit.md>)从私存重算后发布。[取液安全抬针](<water-intake-lift.md>)已接入定位执行器。[取液阀切换](<water-intake-valve.md>)和[取液执行器](<water-intake-pump-executor.md>)已接入针筒运动及库存结算。

## 受控输入与选量

[取液上下文](<../../src/application/tasks/water-intake-context.ts>)复用 WaterLifecycleContext，核对当前任务、预算和可信同来源余量。nextBatchIndex 与原余液批次共用入口门禁，后续批次须先确认上一批已排液并抬针。

上下文选取唯一、已知且批次匹配的来源库存。[共用取液选量](<../../src/domain/intake-volume.ts>)供加水及[添加来源准备](<add-intake-preparation.md>)使用。库存剩余量减去已有预留后，换算为可执行的完整脉冲。针筒空余容量同样扣除已有余量，并在有理数域向下取整。

选量同时受整动作剩余脉冲、单段上限和方向行程限制。取液使用针筒配置的 direction，AT1 上限按实际方向选择。仍有可排余量时，入口拒绝取液准备。

## 候选与版本

候选递增任务存储版本、任务版本及进度序号。首次批次下标为 0，后续批次加 1。父阶段进入 source，子阶段为 lift，方向为 aspirate。固定管路只保存水源身份，后续抬针阶段准备安全高度。

依赖包含位置、针筒、阀和液路版本。来源依赖保存来源版本及库存实体版本，后续提交从私存重新核对。候选另保存设备和库存的实体版本。

准备保持预算、库存和设备原值。[针筒取液候选](<water-intake-pump.md>)从当前来源库存构造三实体预留及成功结算。[取液三实体提交](<intake-pump-effect-commit.md>)已接入私存重算和刷盘发布。[取液执行器](<water-intake-pump-executor.md>)已串联原生派发、事实保存及三实体结算。

## 验证入口

[取液准备测试](<../../tests/application/water-intake-preparation.test.ts>)覆盖首次与后续批次，核对剩余量、容量、库存和双方向行程选量。测试使用非整数库存与余量，核对向下取整、输入保持原值及候选冻结。未知库存、错误批次及重复来源库存均拒绝。后续批次还验证原定位依赖失效及前批确认量不足的拒绝路径。

取液准备的 11 项测试通过，并随取液提交继续回归。提交、重放及 UV 兼容验证结果见[生命周期提交说明](<water-lifecycle-commit.md#验证入口>)。服务准入保持全等待和单 UV。
