# 加水生命周期提交与重放

[生命周期草稿](<../../src/application/tasks/water-lifecycle-draft.ts>)已接入批次准备和父完成提交，遵守[生命周期提交规格](<../spec/water-lifecycle-commit.md>)。私存重算后，准备只发布任务，完成同时发布任务和设备。服务准入保持全等待和单 UV。

## 闭合契约与应用入口

[独立契约](<../../../contracts/src/water-lifecycle-commit.ts>)使用 water_lifecycle_committed 事件，区分 prepare 和 complete。操作枚举由 contracts 维护，原纯候选复用同一枚举。完成结果只接受已完成加水进度。

[分支校验器](<../../src/infrastructure/persistence/water-lifecycle-validation.ts>)按操作装配完整静态表，分别编译并预热原闭合 Schema。应用入口与私存校验复用同一分支 Schema 的编译缓存。整体联合继续用于契约导出。

初始进度为空时，准备入口在候选内部生成 inspect，并在同一次任务替换中占用预算。已有父进度须匹配节点。返回 intake_required 时保持原状态。

完成入口保留原纯候选的两实体替换，另绑定最近定位操作、提交和本次完成事件 UUID。所有原生关联字段在生命周期边界去除。

## 私存匹配与发布

[匹配器](<../../src/infrastructure/persistence/business-water-lifecycle-matching.ts>)按操作使用静态完整表。prepare 从当前任务和设备重新装配完整草稿，核对设备版本及全部替换。

complete 先核对最近定位索引中的原操作、提交及两实体快照，再重算完成候选。定位 UUID 正确但快照已过期时，新的当前完成候选仍被拒绝。

[业务状态](<../../src/infrastructure/persistence/business-commit-state.ts>)在原队列核对身份、版本及私存前提。[写入器](<../../src/infrastructure/persistence/journal-writer.ts>)同步成功后才发布，准备和完成的同步失败均保留原实体。

## 完成事件身份与恢复

完成记录使用 payload.completion_event_id 作为实际 event_id，液路及 ActionResult 引用同一身份。完成记录不固定全局前驱，任务、设备及定位索引负责拒绝陈旧状态。

恢复记录仍固定原前驱。内部记录身份的 previous 只有在加水完成时为空；恢复分支继续校验序号及哈希。

[模拟 Codec](<../../src/infrastructure/persistence/simulation-journal-codec.ts>)复核完成记录头身份。[重放](<../../src/infrastructure/persistence/simulation-journal-replay.ts>)复用原私存匹配，同内容去重沿用原回执。合法哈希不能使错误预算、余量或完成依据生效。

正式恢复保留准备预算，并中断原任务。旧生命周期草稿不能继续推进，已有定位索引在状态交接中深复制。

## 验证入口

[生命周期提交测试](<../../tests/persistence/water-lifecycle-commit.test.ts>)使用独立模拟 Pico，覆盖非零和零位移入口。两种入口均验证空进度准备、连续排液及父完成。完整重放后实体同值，完成记录、液路和 ActionResult 使用同一事件 UUID。

故障测试验证同步前不可见、同步失败保留旧值及旧准备排队拒绝。篡改测试覆盖预算、设备版本、父节点、定位关联、余量和完成依据。正式恢复及索引快照过期分别验证拒绝路径。

生命周期测试统一使用 60 秒用例期限。Vitest forks 显式接收 --execArgv=--max-old-space-size=8192，保证测试 Worker 获得 8 GiB 堆上限。设备通信沿用原期限。

关键验证通过 30 个文件、268 项测试。其中生命周期提交 15 项，契约测试 175 项。验证覆盖原恢复前驱、尾隔离及 UV 路径。[共享 Schema 编译](<../../../docs/impl/schema-compilation.md>)已接入，避免重复内联产生巨型校验函数。
