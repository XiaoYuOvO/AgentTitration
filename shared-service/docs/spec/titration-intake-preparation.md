# 滴定首次来源准备与提交

## 范围

承接[检查提交](<titration-inspection-commit.md>)的首个Source，为滴定构造来源取液传输并持久化。遵守[动作行为](<action-behavior.md#滴定>)和[视觉补取规则](<../../../docs/spec/vision-collaboration.md#自动补取与披露>)：在容量、库存和行程内尽量取满，来源取液不占用目标预算。本入口仅准备首个来源传输；[来源定位](<titration-source-position.md>)承接安全抬针、平移和下针，Refill、阀/泵及视觉绑定由后续增量接入，正式能力保持8类。

## 受控前提

application/tasks/titration-intake-context.ts定义私有构造的TitrationIntakeContext，接收task、device、inventories、now_ms，可复用ValidatedTaskDefinition。固定定义及current、设备和库存结构、实体身份均在边界验证，内部保存冻结副本。

任务须Running，已有started_at，空finished_at、pause和inflight_unit，无cancel_intent。当前动作与父进度均为未完成Titrate，身份和下标匹配。父进度必须为原首次检查得到的Source：node_index=1，无传输、清洗、窗口、段、补取、终点及最终判断；修订、请求预算和零已用/预留与原初值一致。

上下文将相同身份、节点和vision_session_id投影为临时Inspect输入，复用TitrationInspectionContext校验完整资源及预算；投影只用于纯校验，权威Source状态保持原值。父进度其余字段须逐值等于原初值转Source的结果，设备依赖另按本次状态复核。固定资源和会话不重新分配。

错误采用TitrationIntakeErrorCode.InvalidState、InvalidIdentity、PreconditionFailed，业务值为对应小写snake_case。原检查输入错误在本边界归一InvalidState；节点UUID或与父节点重复为InvalidIdentity；实时设备、内容、依赖和库存不足为PreconditionFailed。

## 当前设备及精确选量

设备须Synced、有通信代次、Idle、armed可信true、无未决影响。SYRINGE能力、运动配置、参考、位置、停止及资源版本有效，位置在固定行程内。液路、内容和阀版本已知；非空内容须同来源同批，且少于一个完整标定脉冲。来源按固定source.x/y唯一匹配active网格，source.depth_z经原位置解析器校验。

首检查来源依赖为空，父设备依赖须等于本次intakeDependencyVersions(device, [])。库存唯一、结构与实体身份有效，已知、同批、无未决影响。可用量为remaining减reserved；时间为可精确表示的整数，created_at≤started_at≤updated_at≤now_ms。

复用selectIntakeSteps及wholeStepsIn。remaining_steps参数使用固定完整针筒容量所含的完整标定脉冲，不使用目标预算剩余量。与真实剩余容量、可用库存、单段上限、当前方向剩余行程及AT1有符号边界共同取最小正整数。保留已有分数余液；无可执行脉冲时拒绝准备。来源库存和目标预算此时均不预留、不扣减。

## 纯候选及提交

application/tasks/titration-intake-preparation.ts提供prepareTitrationIntake(input, transfer_node_id)，新节点为UUID且区别于父节点。结果operation为TitrationIntakeOperation.Prepare，携带设备/库存身份及预期存储版本、now_ms和单任务changes。父stage保持Source，node_index加1，捕获唯一当前来源库存依赖；transfer_progress为Aspirate/Source/Lift，保存selected_steps、confirmed_steps=0、来源批次、固定标定、新节点及空在途。任务version/task_version/progress_seq各加1，updated_at为本次时间；预算、固定资源、会话及其他父字段保持原值。

application/tasks/titration-intake-commit.ts提供prepareTitrationIntakeCommit(input, identity)，身份为commit_id、operation_id、parent_node_id、transfer_node_id及correlation。父节点须匹配，correlation绑定当前task/action/operation并移除原生发送字段。

TitrationLifecycleOperation增加PrepareIntake（prepare_intake）。TitrationIntakeCommitSchema/RecordSchema为闭合单任务变体；payload包含operation、空action_result、device_id/expected_device_version、inventory_id/expected_inventory_version、parent_node_id、transfer_node_id和now_ms，input_event_ids/settlement_keys为空。生命周期Commit/Record从单操作别名整体替换为Inspect与PrepareIntake联合，原Inspect线格式保持。

## 私存与发布

新增business-titration-lifecycle-matching.ts，以静态完整操作表和具体类装配Inspect及PrepareIntake，复用原Inspect匹配。来源准备从私存当前任务、设备和库存重建候选，先核对设备及库存存储版本，再逐值比较完整草稿；不能采用草稿替换值作为重算输入。

新增titration-lifecycle-validation.ts，通过静态完整表装配两个具体Schema验证器，提交和日志共用；业务重放继续复用原事件处理类。同步业务状态门禁及生成脚本，增加两份Intake Schema名称。原任务CAS、同步后发布、同内容幂等、同步故障冻结和Interrupted恢复拒绝沿用；本地非模拟模式保持不支持。无新增依赖、没有设备发送。

## 文件与关键验证

新增上述两份候选/上下文、提交包装和两份持久化装配文件；修改原滴定契约、校验/编码/私存装配和生成脚本。关键测试新增tests/fixtures/titration-intake.ts、tests/application/titration-intake-preparation.test.ts、tests/persistence/titration-intake-commit.test.ts。复用真实Inspect提交及Memory Writer，不重复实现库存算法。

关键范围为首Source真实交接、选量大于目标预算、容量/库存/行程分批、分数余液、冻结、节点与状态/预算/依赖/库存门禁；私存同步前原值、单任务/物理原值、幂等、完整重放、合法结构/哈希篡改（选量、资源/预算/会话、库存版本）拒绝，以及原Inspect仍可重放。只补主流程与主要故障。

主Agent统一运行：

```powershell
npm run typecheck
npm run generate
npm run lint
node --max-old-space-size=8192 node_modules/vitest/vitest.mjs run shared-service/tests/application/titration-intake-preparation.test.ts --pool=forks --maxWorkers=1 --execArgv=--max-old-space-size=8192
node --max-old-space-size=8192 node_modules/vitest/vitest.mjs run shared-service/tests/persistence/titration-intake-commit.test.ts --pool=forks --maxWorkers=1 --execArgv=--max-old-space-size=8192
node --max-old-space-size=8192 node_modules/vitest/vitest.mjs run shared-service/tests/persistence/titration-inspection-commit.test.ts --pool=forks --maxWorkers=1 --execArgv=--max-old-space-size=8192
node --max-old-space-size=8192 node_modules/vitest/vitest.mjs run shared-service/tests/application/dropwise-intake-preparation.test.ts --pool=forks --maxWorkers=1 --execArgv=--max-old-space-size=8192
```

先独立提交方案与受影响引用再编码；首轮计数，最多3轮，第三轮失败须暂停协商。保留用户文件和旧数据，M1-G2全部验收后暂停人工审查。当前用户未决决策：无。
