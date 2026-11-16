# 滴加来源补取准备

[来源上下文](<../../src/application/tasks/dropwise-intake-context.ts>)与[准备候选](<../../src/application/tasks/dropwise-intake-preparation.ts>)按[来源准备规格](<../spec/dropwise-intake-preparation.md>)选择整动作剩余用量的补取批次。容量批次保留固定份下标、当前份量和份内已送量。

## 固定份量与当前前提

DropwiseIntakeContext 以固定任务定义复核当前 Running/Source，要求无暂停、取消、在途、传输或清洗。期限沿[准备期限规则](<dropwise-next-portion.md#跨准备链传递期限>)保留至后续份首次排液。总脉冲来自原固定标定量化，当前份量复用 portionSteps；累计已送量等于前序份总脉冲加本份已送量，本份尚未送满。预算请求与标定一致，used_steps 等于累计已送量，预留均为 0。

active 网格来源按固定格位唯一选择，停用历史来源可保留同一格位。来源下针深度使用原位置解析器。设备同步、许可、空闲及针筒参考、位置、停止、能力和版本前提在本次复核；捕获的 intakeDependencyVersions 必须与当前设备同值。

内容须已知，非空时同来源同批且不足一个完整标定脉冲。已有完整可排脉冲由后续目标准备使用。库存按唯一来源和批次检查已知状态、未决影响与身份，新上下文捕获本次库存版本。

## 选量与候选

补取量使用原 selectIntakeSteps。输入是整动作剩余脉冲、已有精确分数内容、固定容量、库存剩余与预留、完整单脉冲体积及针筒方向和行程。选量受容量、库存、单段、剩余行程及 AT1 位移边界限制，可以跨越多个固定份。

prepareDropwiseIntake 使用区别于父节点的新 UUID，将传输建立为 Source/lift、Aspirate、confirmed_steps=0。所选量保存在 transfer_progress.selected_steps。父阶段保持 Source，份下标、份量、份内与累计已送量和批次下标保持原值。

候选只替换任务，存储 version、task_version 和 progress_seq 各加 1，并捕获设备及唯一药品来源库存依赖。预算、库存与设备保持原值。结果通过原任务 Schema 后深冻结；时间沿创建、开始、更新至本次时间递增或相等。

## 验证入口

[关键测试](<../../tests/application/dropwise-intake-preparation.test.ts>)通过原滴加检查提交创建 Source 输入，覆盖：

- 23 脉冲按 10 份时，首次按整动作选量，保留首份 2。
- 容量分批、同来源分数内容保留、库存扣预留及向下取整、当前方向剩余行程。
- 第四份中途补取保持份下标 3、份量 3、份内已送 1、累计已送 7 和批次下标 2，补取整动作剩余 16 脉冲。
- 份量和预算失配、旧设备依据、未知或异来源内容、库存失配、来源深度和节点错误，以及候选冻结与输入隔离。

关键验证通过：本功能 10 项、滴加首次检查 12 项、检查提交持久化 9 项、添加取液准备 9 项、加水生命周期 16 项，共 56 项。类型检查、契约生成及 lint 通过；lint 为 0 错误、139 条警告，其中本上下文 currentParent 新增 1 条复杂度警告。

[来源准备提交](<dropwise-intake-commit.md>)已接入单任务同步发布、私存重算与重放，[来源定位](<dropwise-source-position.md>)已接入三阶段及新鲜查询。[连续取液驱动](<dropwise-intake-driver.md>)串联来源阀、泵及抬针，正式装配见[滴加运行会话](<runtime-dropwise-service.md>)。
