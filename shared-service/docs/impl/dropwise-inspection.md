# 滴加初始进度与首次检查

[初始进度与上下文](<../../src/application/actions/dropwise-inspection-context.ts>)按[首次检查规格](<../spec/dropwise-inspection.md>)固定滴加总量、首份和预算前提。[纯检查](<../../src/application/actions/dropwise-inspection.ts>)只选择来源或目标准备入口，后续阶段负责实际取排量、库存和机械前提。

## 固定分份与上下文

initialDropwiseProgress 使用完整 SYRINGE 标定量化总脉冲，复用原 portionSteps(total, count, 0) 固定首份量。初始为 Inspect、未完成，全部已送量、份下标及批次下标为 0，期限与子进度为空，依赖为空。通过原闭合 DropwiseProgress Schema 后返回冻结副本。

DropwiseInspectionContext 捕获固定任务定义，再以 current 核对本次任务。运行状态、动作与父身份须匹配，暂停、取消及在途为空，进度须等于对应节点的完整初始值。当前预算的请求纳升及标定身份版本一致，已用与预留为 0；其他动作预算无预留。上下文隔离并冻结任务设备副本。

## 余液与阶段选择

已知精确空针筒进入 Source。非空时 source_id、batch_id 必须匹配固定 active 网格来源；至少含一个完整标定脉冲时进入 Target，同来源不足一脉冲的分数内容进入 Source，供后续补取。

未知液路内容及未决影响返回锁定 DeviceUnknown。超容量、其他来源或批次的余液返回普通 PreconditionFailed，缺失或重复来源返回普通 SourceUnavailable。来源与目标位置使用原位置解析器复核。首次检查不自动增加前置清洗。

成功候选只增加父节点下标并捕获本次 intakeDependencyVersions(device, [])，份下标、首份量、总量、已送量和子进度保持原值。暂停保留原进度。检查不写日志或发送命令。

## 验证入口

[检查测试](<../../tests/application/dropwise-inspection.test.ts>)覆盖：

- 23 脉冲按 10 份固定首份 2，零脉冲和不足份数拒绝，节点身份与冻结。
- 空内容、同来源同批的完整或分数余量，以及不足一脉冲时的补取选择。
- 来源或批次不符、超容量、未知内容及未决影响的普通或锁定暂停。
- 启用来源缺失或重复、同格位停用历史来源共存，来源下针深度和目标位置解析失败，预算或首份进度篡改及固定定义变化。

关键验证通过：滴加检查 12 项，原分份数值 68 项、添加检查 12 项、加水生命周期 16 项。类型检查、133 份契约生成及 lint 通过；lint 为 0 错误、138 条警告，其中本次新增上下文和检查各 1 条复杂度警告。

[启动检查持久化](<dropwise-inspection-commit.md>)已接入原子开始、暂停和私存重放重算。[完整滴加父驱动](<dropwise-driver.md>)负责后续定位、补取、分份发送与间隔，正式装配见[滴加运行会话](<runtime-dropwise-service.md>)。
