# 滴加启动检查持久化

[滴加检查提交](<../../src/application/tasks/dropwise-inspection-commit.ts>)按[启动检查规格](<../spec/dropwise-inspection-commit.md>)将开始时间、首次阶段选择或暂停保存为一次单任务替换。设备、库存与预算保持原值，后续定位和取排液继续使用固定份量。

## 候选与发布

入口以 ValidatedTaskDefinition 固定并复核当前任务，将合法 Accepted 或 Running 的空进度建立为内部 Running/Inspect。已有进度须等于对应父节点的完整初始值。随后调用原 inspectDropwise，复核固定预算与首份状态，选择 Source、Target 或普通/锁定暂停。

Accepted 首次设置 started_at；Running 保留原值，支持后续动作交接。task_version 和存储 version 各加 1，progress 变化才增加 progress_seq。全部时间有序，返回值深冻结。

暂停保留 Inspect。普通暂停允许 Resume、Cancel；锁定暂停允许 Cancel、Reconcile，required_items 和 reconciliation_id 保持空。物理内容与未决影响保持原值。

## 闭合契约与权威重算

[滴加生命周期契约](<../../../../contracts/src/dropwise-lifecycle-commit.ts>)的 Inspect 变体使用 dropwise_lifecycle_committed。提交与记录均闭合，payload 保存设备预期存储版本及父节点、暂停和时间，changes 仅有任务，原生发送字段从 correlation 移除。生命周期联合还装配[来源准备提交](<dropwise-intake-commit.md>)，原检查变体格式保持。

[私存匹配器](<../../src/infrastructure/persistence/business-dropwise-inspection-matching.ts>)读取当前任务和设备，核对设备存储版本，调用相同入口重建完整候选再逐值比较。原任务 CAS 继续生效。闭合 Schema 通过与哈希正确都不能替代重算。

业务校验器、模拟日志校验器与重放处理器采用原静态具体类装配。原串行写入器负责刷盘后发布、重复回执、旧候选及同步失败冻结；重放沿相同业务重算路径恢复。

## 验证入口

[应用测试](<../../tests/application/dropwise-inspection-commit.test.ts>)覆盖首次原子开始、同来源余液复用、Running 后续动作、普通和锁定暂停、初始预算与时间及身份拒绝。

[持久化测试](<../../tests/persistence/dropwise-inspection-commit.test.ts>)使用原内存日志写入器，覆盖：

- Source、Target 和暂停的零发送提交、完整重放及重复回执。
- 同步前保持 Accepted、排队旧候选仅首个发布，以及同步失败保留原任务并冻结写入。
- 阶段、份量、预算、暂停与设备版本篡改在私存和合法哈希重放中拒绝。
- 正式恢复将任务中断后拒绝旧候选，闭合契约拒绝库存字段和原生关联。

关键验证通过：应用候选 7 项、持久化 9 项、原滴加纯检查 12 项、添加检查提交 9 项、模拟重放 1 项，共 38 项。类型检查与契约生成通过；lint 为 0 错误、139 条警告。滴加匹配使用独立方法，公共校验方法保持原复杂度。

[完整滴加父驱动](<dropwise-driver.md>)串联定位、取排液、间隔及父完成，正式装配见[滴加运行会话](<runtime-dropwise-service.md>)。
