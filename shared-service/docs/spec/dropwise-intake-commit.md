# 滴加来源准备提交

## 范围与候选

prepareDropwiseIntakeCommit 将[来源补取准备](<dropwise-intake-preparation.md>)保存为单任务提交。输入为当前任务、设备、库存、now_ms，身份为 commit_id、operation_id、parent_node_id、transfer_node_id 和 correlation。父节点须匹配当前进度，新节点通过原准备入口验证。

候选沿用 prepareDropwiseIntake，保留固定分份、已有精确分数内容和完整当前前提。只发布 Source/lift 任务及所选量和设备、来源库存依赖；预算、设备及库存保持原值。实际定位、阀泵与取液结算由[来源连续驱动](<dropwise-intake-driver.md>)执行，完整串联见[完整滴加驱动](<dropwise-driver.md>)。

## 闭合生命周期联合

DropwiseLifecycleOperation 增加 PrepareIntake，业务值 prepare_intake。DropwiseIntakeCommitSchema 与 DropwiseIntakeRecordSchema 沿用 dropwise_lifecycle_committed，闭合 payload 包含设备与库存的身份和预期存储版本、父节点、新传输节点、now_ms、操作及 null 的 action_result。

changes 恰好一个已有任务替换，input_event_ids 和 settlement_keys 为空。correlation 绑定任务、动作和 operation_id，并移除原生 unit_id、communication_generation、pico_request_id、member_index。DropwiseLifecycleCommitSchema与RecordSchema按各具体操作联合，分别保留闭合字段和判别关联；完整操作集合见[父动作完成契约](<dropwise-completion.md#两实体完成与液路记录>)。公共模拟业务联合及生成脚本使用生命周期联合，并输出各变体与联合。

业务提交校验和日志校验按静态完整操作表装配各操作的具体校验类，分别编译草稿或记录。未知操作保留不支持语义。

## 私存与重放

滴加生命周期匹配器按静态完整操作表选择各操作的具体匹配器。Inspect 复用原检查匹配函数。取液准备读取当前私存任务、设备与库存，核对设备和目标库存存储版本，从当前全部库存重建原候选并逐值比较。目标准备读取当前任务和设备，按原份内选量入口重算。任务 CAS 沿用原规则；外部读取副本不能修改同版本基值后伪造选量。

业务提交与日志重放均强制经过相同匹配。单任务内容、份量、预算、传输选量、来源依赖、身份与版本必须同值，合法哈希不能替代业务重算。

串行写入器在同步前保持旧任务可见，成功后一次发布。相同 commit_id 与内容返回原回执，排队的旧候选在前序发布后拒绝。同步失败保留已发布状态并冻结后续写入。

正式恢复将任务置为 Interrupted，保留已经发布的 Source/lift、所选量和零预算占用。未提交的旧准备、换新提交 UUID 的旧准备及用恢复后实体重新构造均不能继续运行。

## 代码与验证

契约扩展 contracts/src/dropwise-lifecycle-commit.ts；入口位于 application/tasks/dropwise-lifecycle-draft.ts；静态 Schema 操作表放在 infrastructure/persistence/dropwise-lifecycle-validation.ts，业务匹配放在 business-dropwise-lifecycle-matching.ts。原检查匹配函数保留，主存储只替换滴加专用匹配入口，公共校验复杂度保持原值。

关键持久化测试从真实 Accepted 检查提交进入 Source，覆盖空内容与分数余液、零发送、预算及设备库存原值、完整重放和重复回执；覆盖同步前可见、排队旧候选、同步失败、传输量/份状态/预算/来源依赖及设备库存版本篡改的私存和合法哈希重放拒绝、同版本读取副本伪造库存以及恢复前后旧候选。闭合契约拒绝原生关联、额外库存替换和未知操作，本地任务模式保留不支持语义。

```powershell
npm run typecheck
npm run generate
npm run lint
node --max-old-space-size=8192 node_modules/vitest/vitest.mjs run shared-service/tests/persistence/dropwise-intake-commit.test.ts --pool=forks --maxWorkers=1 --execArgv=--max-old-space-size=8192
```

回归滴加来源纯准备、应用检查提交、检查持久化和模拟重放。沿用原生枚举、具体判别变体、受控上下文与冻结规则，无新增依赖。先单独提交方案再编码；本功能关键验证从第 1 轮计数，最多 3 轮，保留用户变更及旧运行数据。正式服务装配见[单滴加运行装配](<runtime-dropwise-service.md>)。
