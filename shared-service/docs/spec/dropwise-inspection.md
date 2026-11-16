# 滴加初始进度与首次检查

## 范围与依赖

滴加遵守[动作行为](<action-behavior.md#滴加>)，整动作先量化再按固定份数均衡分份。复用原 numeric.portionSteps，不按容量批次重新分份。本入口只产生初始进度与首次阶段选择，[检查提交](<dropwise-inspection-commit.md>)负责持久化；定位、补取、发送、间隔及可选后置清洗由[完整滴加驱动](<dropwise-driver.md>)串联。正式服务装配见[单滴加运行装配](<runtime-dropwise-service.md>)。

代码位于 application/actions/dropwise-inspection-context.ts 和 dropwise-inspection.ts，关键测试为 tests/application/dropwise-inspection.test.ts。保留原 DropwiseProgress Schema、原生枚举、私有受控上下文和深复制冻结规则。

## 初始进度

initialDropwiseProgress 接收 ValidatedTaskDefinition、动作下标和父节点 UUID。固定动作为 Dropwise，身份来自 action_ids。按完整 SYRINGE 标定量化总脉冲，再调用 portionSteps(total, dropwise_portions, 0) 校验至少每份一脉冲并固定首份量。

初始进度为未完成 Inspect，node_index、portion_index、batch_index 为 0，delivered_steps 与 portion_delivered_steps 为文本 0，portion_steps 为首份量。deadline_at、pending_unit_id、clean_progress、transfer_progress 为空，设备及来源依赖为空。返回闭合 Schema 验证后的冻结副本。

## 受控上下文

DropwiseInspectionContext 先创建或复用固定定义，再以 current 复核任务；任务和设备深复制冻结。运行状态为 Running，空暂停与在途、无取消意图及完成时间，当前动作和父进度均为未完成 Dropwise，动作身份与下标匹配。

当前进度须等于该固定动作与节点的初始进度，防止总量、首份量、已送量、份下标、批次、期限或子进度被带入首次检查。预算按当前动作唯一匹配，请求纳升、标定身份版本、已用 0 和预留 0 须一致，其余动作无预留。预算在后续排向目标时才确认；取液只扣来源库存。

结构或身份不符抛 DropwiseInspectionError。运行条件不足返回有限 PauseReason 的暂停候选，不修改输入或发布状态。

## 内容与来源选择

先检查液路及针筒内容已知、设备无未决影响，否则返回 locked=true 的 DeviceUnknown。以精确比例检查内容不超过固定针筒容量，超过时普通 PreconditionFailed。

按固定 source.x/y 唯一匹配 active 网格来源，并解析来源下针位和目标管位置。来源缺失或重复返回 SourceUnavailable，位置解析失败返回普通 PreconditionFailed。滴加首次检查不自动增加前置清洗。

精确空内容进入 Source；非空内容只有 source_id 和 batch_id 与固定来源一致时可用，否则普通 PreconditionFailed。已知内容至少含一个完整标定脉冲时进入 Target；同来源不足一脉冲的分数余液进入 Source，后续按已有内容补取。沿用[加水余量判断](<water-lifecycle-transition.md>)对已知内容的语义，不以添加的空针筒约束替代滴加复用规则。

成功候选只将 node_index 加 1，stage 设为 Source 或 Target，并捕获 intakeDependencyVersions(device, [])。份下标、首份量、已送量及子进度保持初始值；此候选只选择后续准备入口，具体取排量、库存和运动门禁由各阶段复核。暂停返回原进度，依据限于 DeviceUnknown、SourceUnavailable、PreconditionFailed；locked 字段与原因保持关联。

## 验证与交付

关键测试覆盖：

- 23 脉冲按 10 份初始化首份 2；不足一脉冲/总脉冲不足份数和无效节点拒绝；固定输入与结果冻结。
- 空内容进入 Source，同来源同批整数或分数内容达到一脉冲进入 Target，不足一脉冲进入 Source。
- 来源或批次不符、未知内容、未决影响和超容量返回正确普通或锁定暂停。
- 来源缺失/重复、目标位置失配，以及预算、份下标、首份量或已送量篡改拒绝，固定定义变化拒绝。

回归原 numeric 均衡分份、添加检查及加水生命周期。运行：

```powershell
npm run typecheck
npm run generate
npm run lint
node --max-old-space-size=8192 node_modules/vitest/vitest.mjs run shared-service/tests/application/dropwise-inspection.test.ts --pool=forks --maxWorkers=1 --execArgv=--max-old-space-size=8192
```

先单独提交方案再编码，关键验证从第 1 轮计数，最多 3 轮。仅补主要路径和实际问题回归，保留用户改动及旧运行数据。
