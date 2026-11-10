# 加水余液批次与父完成候选

[批次准备](<../../src/application/tasks/water-batch-transition.ts>)和[父完成](<../../src/application/tasks/water-completion-transition.ts>)已提供纯候选，遵守[生命周期候选规格](<../spec/water-lifecycle-transition.md>)。候选衔接[目标管排液驱动](<water-dispense-driver.md>)，[生命周期提交](<water-lifecycle-commit.md>)负责私存重算与刷盘发布。服务准入保持全等待和单 UV。

## 固定任务与实时前提

[WaterLifecycleContext](<../../src/application/tasks/water-lifecycle-context.ts>)复用已验证固定任务。初始进度使用固定水动作、标定与注入父节点，量化整动作总量。

动态上下文复制并冻结任务和设备，检查运行状态、来源、预算与累计量。针筒内容、输出、参考、位置及停止状态须已知。同步、许可和能力在本次决策前复核。

completedBatch 共用上一批检查，要求 dispense/done、原目标及来源、本批全量确认和原定位依赖。后续准备和父完成使用同一检查。

## 批次准备

本批选量取剩余量、余量完整脉冲、单段上限、方向行程和协议范围的最小值。余量通过 BigInt 交叉比例计算，再向下取整。

余量不足 1 个脉冲时返回 intake_required。有可信余量但无可用行程时返回 precondition_failed。prepared 只替换任务，预算占用本批脉冲，已用和已送保持原值。候选保存当前设备版本，供后续写入器重算。

取排液子阶段从 lift 开始，固定新子节点、目标管、来源及标定。新任务候选可直接构造原定位预留。从取液成功的 aspirate/done 准备目标排液时，completedIntake 核对来源、标定、完整确认量和当前依赖。排液沿用取液批次下标，下一批排液才增加下标。[完整加水驱动](<water-driver.md>)负责串联。

## 父动作完成

完成还要求累计已送等于固定总量，预算无预留，XY 停止于目标且 Z 停止于安全高度。末动作使任务成功；存在后续动作时递增下标并清空当前进度。

任务和设备构成两实体候选，ActionResult 保存完成进度。液路版本递增，建立当前加水动作及 water_completed 依据。内容、阀输出、来源和库存保持原值，可信余液继续保留。

调用方分配完成提交事件 UUID。液路依据和 ActionResult 引用同一身份。[生命周期写入器](<water-lifecycle-commit.md>)使用该记录身份并校验原完成阶段，刷盘后发布。

## 验证入口

[生命周期测试](<../../tests/application/water-lifecycle-transition.test.ts>)覆盖以下路径：

- 有理数选量、剩余量上限、行程与分段。
- 后续批次保持累计量并分配新子节点。
- 未知内容、错误来源和预算占用门禁。
- 完成条件、可信余液保留及后续动作。

独立模拟 Pico 完成定位、查询、切阀、排液及抬针后，测试构造父完成候选。写入器中的两实体仍保留原值，验证构造候选不会提前发布。

首轮关键验证通过，共 6 个文件、81 项测试，包含 16 项生命周期候选测试。回归覆盖排液驱动、泵候选、泵执行器、定位及单 UV。

类型检查、构建及 93 份 Schema 生成通过。lint 为 0 条错误、78 条复杂度警告。只读审查提出的剩余量上限测试缺口已补齐并验证。
