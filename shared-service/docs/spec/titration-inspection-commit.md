# 滴定原子启动与检查提交

## 范围

将[滴定首次检查](<titration-inspection.md>)的Source/Target或暂停候选写入原权威日志。复用原业务CAS、同步发布、幂等和重放；本入口只替换任务，不发送设备命令，不开放加液窗口。正式服务仍为[8类装配](<../impl/service-start.md>)，Source由[首次来源准备](<titration-intake-preparation.md>)承接，机械执行和视觉绑定继续接入。

## 输入与原子启动

application/tasks/titration-inspection-commit.ts提供prepareTitrationInspectionCommit。输入为task、device、now_ms；身份为commit_id、operation_id、parent_node_id、vision_session_id、pause_id及correlation，标识均使用UUID。

以ValidatedTaskDefinition及current复核固定计划、快照和动作身份。任务为Accepted或Running，无暂停、取消意图、在途及完成时间。Accepted只能位于首动作且started_at/progress为空；Running须已有started_at，progress为空或逐值等于当前节点、视觉会话及plan_revision的原初始Inspect。调用方分配本步vision_session_id，后续检查不得替换已有初值会话。

创建、更新、开始及本次时间须有序，now_ms为可精确表示的整数时间；递增的存储version、task_version、progress_seq须可精确表示。非法输入沿TitrationInspectionError.InvalidInput，不用异常文本扩展码。

候选内部先建立Running/Inspect，再调用原inspectTitration复核预算与固定项目资源。Accepted启动及检查合为一次提交；Running保留原started_at，支持前一动作交接后的空进度。原计划、资源包、预算及plan_revision保持原值。

## 结果与版本

Advance保存Source或Target；Pause保留原Inspect并将状态改为Paused，pause_id来自本次身份，required_items为空、reconciliation_id为空。

| 原因 | 锁定 | allowed_operations |
|---|---|---|
| DeviceUnknown | true | Cancel、Reconcile |
| PreconditionFailed | false | Resume、Cancel |

任务存储version与task_version各加1，progress发生变化时progress_seq加1，否则保留。updated_at为本次时间；dose_epoch、段、补取及结论均保持空。当前动作下标、设备和库存不变。

## 契约及装配

contracts/src/titration-lifecycle-commit.ts新增TitrationLifecycleOperation.Inspect（inspect）与JournalEventType.TitrationLifecycleCommitted（titration_lifecycle_committed）。TitrationInspectionCommitSchema及TitrationInspectionRecordSchema闭合；TitrationLifecycleCommitSchema/RecordSchema及类型联合本Inspect与[首次来源准备](<titration-intake-preparation.md#纯候选及提交>)，各变体保持精确操作关联。

payload包含operation、空action_result、device_id、expected_device_version、parent_node_id、vision_session_id、pause_id、now_ms。单任务替换的expected_version必须为正；input_event_ids和settlement_keys为空。correlation绑定当前task/action/operation，剔除unit_id、communication_generation、pico_request_id、member_index。

同步公共业务事件类型、SimulationBusinessCommit/Record联合、公共导出和生成脚本的四个Schema名称。采用具体提交及日志校验器、具体业务重放类，在原静态完整表中装配；本地非模拟写入模式继续不支持该事件。私存匹配器使用当前任务和设备，核对设备存储版本，再用同一入口及记录身份重建候选并逐值比较；任务存储版本由原CAS复核。完整重放采用同一匹配，结构和哈希合法的伪造仍须拒绝。

BusinessCommitState将启动、滴加及滴定生命周期门禁收拢到独立短方法，保持既有顺序及硬复杂度上限20；不新增通用动态分派框架。无新增依赖。

## 发布与恢复

同步完成前保持原任务可见，成功后一次发布。相同commit_id和内容返回原回执；不同内容拒绝。排队旧候选换新身份仍复核当前实体。同步失败保留旧任务并冻结写入。正式恢复后的Interrupted任务拒绝旧检查候选，不重建会话或重发设备命令。

## 关键验证

新增tests/fixtures/titration-inspection-commit.ts、tests/application/titration-inspection-commit.test.ts及tests/persistence/titration-inspection-commit.test.ts。应用覆盖Accepted启动、Running交接及复用初值、空/可信余液选择、两类暂停、会话失配和时间/版本/资源错误。持久化覆盖刷盘前原值、单任务发布与物理原值、幂等、完整重放/fork、排队旧候选拒绝、同步故障冻结、合法Schema下的进度/预算/会话/资源/暂停/旧设备版本篡改在私存及合法哈希重放中拒绝，以及正式恢复门禁。

主Agent统一执行：

```powershell
npm run typecheck
npm run generate
npm run lint
node --max-old-space-size=8192 node_modules/vitest/vitest.mjs run shared-service/tests/application/titration-inspection-commit.test.ts --pool=forks --maxWorkers=1 --execArgv=--max-old-space-size=8192
node --max-old-space-size=8192 node_modules/vitest/vitest.mjs run shared-service/tests/persistence/titration-inspection-commit.test.ts --pool=forks --maxWorkers=1 --execArgv=--max-old-space-size=8192
node --max-old-space-size=8192 node_modules/vitest/vitest.mjs run shared-service/tests/application/titration-inspection.test.ts --pool=forks --maxWorkers=1 --execArgv=--max-old-space-size=8192
node --max-old-space-size=8192 node_modules/vitest/vitest.mjs run shared-service/tests/persistence/dropwise-inspection-commit.test.ts --pool=forks --maxWorkers=1 --execArgv=--max-old-space-size=8192
node --max-old-space-size=8192 node_modules/vitest/vitest.mjs run shared-service/tests/persistence/simulation-journal-replay.windows.test.ts --pool=forks --maxWorkers=1 --execArgv=--max-old-space-size=8192
```

先独立提交本方案、原检查边界及M1/导航引用，再编码。同功能首轮即计数，最多3轮，第三轮仍失败须暂停协商。只补主流程关键测试，保留用户文件和旧数据。M1-G2全部验收后暂停人工审查。当前未决用户决策：无。
