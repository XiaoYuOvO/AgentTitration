# 滴加来源批次准备

## 目标与范围

滴加完成[首次检查](<dropwise-inspection-commit.md>)进入 Source 后，构造网格来源取液传输。本入口产生单任务候选，由[准备提交](<dropwise-intake-commit.md>)负责私存重算和重放；实际来源定位、阀和泵由[来源连续驱动](<dropwise-intake-driver.md>)执行，完整串联见[完整滴加驱动](<dropwise-driver.md>)。预算在排向目标时才确认，来源库存由实际取液结算。

prepareDropwiseIntake 接收 task、device、inventories、now_ms 和新的传输节点 UUID。DropwiseIntakeContext 捕获固定定义及冻结副本，以当前任务和设备、库存复核本次前提。输入与状态错误使用 DropwiseIntakeError.InvalidState，节点错误使用 InvalidIdentity，运行前提不足使用 PreconditionFailed。

## 固定分份与预算

任务须为 Running，已有 started_at，finished_at、暂停及在途为空，无取消意图。当前动作与父进度均为未完成 Dropwise，动作身份与当前下标一致。父阶段为Source，pending_unit_id、transfer_progress和clean_progress为空；deadline遵守[下一份准备期限规则](<dropwise-next-portion.md#准备阶段期限传递>)，补取全程保留。

总脉冲由固定完整 SYRINGE 标定量化。份数取固定 dropwise_portions，当前 portion_steps 等于原 portionSteps(total, count, portion_index)。已完成前序份的脉冲为 floor(portion_index × total / count)，累计 delivered_steps 必须等于该值加 portion_delivered_steps，且当前份尚未送满。

当前预算唯一匹配动作、请求纳升及标定身份版本；used_steps 等于 delivered_steps，reserved_steps 为 0，其他预算无预留。批次下标保持原值，由后续批次收尾推进。容量批次不得改变固定份数、当前份量和份内累计量。

## 当前设备与库存

设备须同步、空闲、运动许可已知开启，无未决影响。针筒能力、参考、位置、停止及资源版本有效，位置在固定行程内，阀版本已知。液路与内容须已知，内容不超过固定容量。非空内容必须同来源同批，且不足一个完整标定脉冲；已有完整可排脉冲应由 Target 准备使用。

来源按固定 source.x/y 唯一匹配 active 网格来源，允许停用历史来源保留同一格位。固定 source.depth_z 使用原位置解析器检查深度。库存唯一、结构有效、实体身份和批次匹配，内容已知且无未决影响；可用库存为 remaining 减 reserved。

父依赖必须与本次 intakeDependencyVersions(device, captured.sources) 同值；原来源捕获的身份、批次、来源版本及库存身份须匹配固定来源。新准备捕获本次来源库存版本。时间须可精确表示，且不早于当前 updated_at，任务创建、开始和更新时间有序。

## 精确选量与下一进度

复用 domain/intake-volume.ts 的 selectIntakeSteps。以 total_steps 减 delivered_steps 作为整动作剩余量；传入已有分数内容、固定容量、库存剩余和预留、完整标定单脉冲体积、固定方向及当前位置。

选量为剩余脉冲、剩余容量完整脉冲、可用库存完整脉冲、单段上限、方向剩余行程及 AT1 有符号边界中的最小值，必须大于 0。补取量可以跨越多个固定份，选量无需截断到当前份剩余量。

prepareDropwiseIntake 验证新节点 UUID 区别于父节点。成功候选保持 Source，父 node_index 增加 1，捕获本次设备及唯一药品来源库存依赖。transfer_progress 保存 Aspirate/Source/lift、所选正整数脉冲、confirmed_steps=0、来源、批次、固定标定及新节点，在途为空。DropwiseProgress 沿用原 Schema，不增加 batch_steps；本次选量保存在 transfer_progress.selected_steps。

任务存储 version、task_version、progress_seq 各增加 1，updated_at 使用本次时间。动作、预算、份下标、份内已送量、累计已送量和批次下标保持原值。结果携带设备及库存身份和预期存储版本，通过任务 Schema 后深复制冻结。

## 代码与验证

实现位于 application/tasks/dropwise-intake-context.ts 和 dropwise-intake-preparation.ts，测试位于 tests/application/dropwise-intake-preparation.test.ts。沿用原生枚举、受控上下文和现有精确数值函数，无新增依赖。

关键测试覆盖真实检查交接至 Source、整动作跨份补取、容量与库存分批、同来源分数余液保留、份内未完成时再次补取且下标不重置。主要拒绝路径覆盖份量/累计/预算失配、旧设备依赖、未知或异来源内容、已有完整脉冲、库存批次或未知状态、来源深度及节点身份错误。上下文与候选隔离输入修改。

```powershell
npm run typecheck
npm run generate
npm run lint
node --max-old-space-size=8192 node_modules/vitest/vitest.mjs run shared-service/tests/application/dropwise-intake-preparation.test.ts --pool=forks --maxWorkers=1 --execArgv=--max-old-space-size=8192
```

回归滴加首次检查、检查提交、添加取液准备及加水生命周期。先单独提交方案再编码；本功能关键验证从第 1 轮计数，最多 3 轮，保留用户改动和原运行数据。
