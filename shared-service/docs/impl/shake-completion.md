# 振荡父完成与任务交接

[纯完成入口](<../../src/application/tasks/shake-completion.ts>)实现[父完成规格](<../spec/action-uv-and-shake.md>)，把末次回程后的 Done/Running 转为父动作结果及任务进度，并由[完整振荡驱动](<shake-driver.md>)自动调用。最后动作进入 Succeeded；存在后续动作时保持 Running，增加动作下标并清空进度。

## 契约与构造

[完成契约](<../../../contracts/src/shake-completion-commit.ts>)固定单成员 Complete、已完成的 Shake 结果、空事实与结算键，以及单个已有任务替换。事件加入通用业务事件子集、模拟提交联合及 Schema 生成入口。

入口复用固定任务定义，核对当前动作、进度身份、完整循环数、固定起点及空期限。RACK 参考、位置和停止必须可信，当前位置为固定起点，设备无未决影响，当前设备及 RACK 依赖与进度一致。完成结果保存本次完成事件和末次停止事实；任务存储版本、task_version、progress_seq 与节点计数按规格增加。设备、库存、预算和完整液路保持原值。

## 私存依据与发布

[私存匹配](<../../src/infrastructure/persistence/business-shake-completion-matching.ts>)先核对最近定位索引的完整任务及设备快照，再核对该索引对应的 Position/Settle。原预留前状态只保存在 Reserve 条目，因此从同一操作的 Position/Reserve 读取原状态，并核对成员所有权与 Shake/Return 阶段。Settle 已由原定位流程核对完整意图、登记和成功终态。

写入器从当前实体重算整个完成草稿。完成 UUID 绑定实际记录 event_id，Codec 核对记录头与载荷同值；同步成功后才发布任务。重放复用相同私存索引和重算规则，拒绝结果篡改并保留有效前缀。同一提交重试沿用原回执。

## 验证

第 2 轮通过 3 个文件、29 项：

- [父完成](<../../tests/persistence/shake-completion.test.ts>)6 项：实际 Pico 完整往返后的任务成功与后续等待交接、事件及事实身份、重复提交、同步前不可见与失败保留、篡改结果和合法哈希重放拒绝、无成功结算依据的 Done 拒绝。
- [循环驱动](<../../tests/application/shake-driver.test.ts>)8 项：固定次数、零停留、原期限与新实例续跑、代次和 UNKNOWN 阻断。
- [加水生命周期回归](<../../tests/persistence/water-lifecycle-commit.test.ts>)15 项：原事件身份、私存核对、同步发布及重放保持。

类型检查、构建及 129 份 Schema 生成通过；lint 为 0 条错误、125 条复杂度警告，比基线增加 3 条。独立只读审查已复核原预留基值和结算关联，当前未发现未解决的确定缺陷或主流程关键覆盖缺口。

## 后续接入

父完成提交、重放及[完整振荡驱动](<shake-driver.md>)的自动调用已接通，[单振荡服务](<service-shake.md>)已装配受理与后台继续。[正式运行会话](<runtime-shake-service.md>)已接通 RACK 准备及 CLI/MCP，M1-G2 其余验收继续进行。
