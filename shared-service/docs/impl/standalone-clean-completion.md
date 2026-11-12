# 独立清洗父动作收尾

[受控上下文](<../../src/application/tasks/standalone-clean-completion-context.ts>)和[完成候选](<../../src/application/tasks/standalone-clean-completion.ts>)落实[收尾规格](<../spec/standalone-clean-completion.md>)。末次抬针后的 Done/completed=false 经零发送的任务、设备两实体提交变为完整完成结果；末动作使任务成功，尚有下一动作则保持 Running 并清空进度交接。

## 前提及完成结果

上下文复核独立父身份、固定次数和末次 Done、空期限及无暂停取消在途。XYZ 有参考和停止依据，XY 位于固定废液位，Z 为安全高度 0。两泵能力、参考、版本、位置和停止依据有效，内容已知且精确为空。来源身份和完整双泵依赖须与当前设备匹配。

完成候选递增任务版本、进度序号和节点下标，将 completed 置为 true。ActionResult 保存完整进度、本次完成时间及完成事件。末动作保留完成进度和 finished_at；后续动作分支递增 action_index，progress 和 finished_at 为空。预算、库存和循环保持原值。

设备版本、设备状态版本和液路版本递增。液路 last_completed_action 保存 Clean 身份及完成事件，证据合并该事件，skip_basis 清空。last_source、原 invalidated_by、空针筒、阀输出与物理资源保持原事实。新完成进度按新设备重算完整双泵依赖。

## 提交、私存与重放

[闭合提交契约](<../../../contracts/src/simulation-commit.ts>)提供 clean_complete，两实体、空事实和结算键、完整 Clean 完成结果。完整操作校验表、业务校验与 Schema 生成使用相同变体。

[业务状态](<../../src/infrastructure/persistence/business-commit-state.ts>)将日志 event_id 固定为 completion_event_id。[日志 Codec](<../../src/infrastructure/persistence/simulation-journal-codec.ts>)同时检查该绑定。[专用匹配器](<../../src/infrastructure/persistence/business-clean-completion-matching.ts>)从当前任务设备重算全部候选并比较，全部任务须无在途。

同步成功后同时发布任务和设备；同步失败保留未完成 Done 和原液路。同内容重试返回原回执，旧候选拒绝。重放使用原时间、相同 Schema 和匹配器，合法哈希篡改仍被拒绝。正式恢复中断任务后拒绝旧收尾。

## 验证入口

[收尾测试](<../../tests/application/standalone-clean-completion.test.ts>)从实际 AT1 与独立模拟 Pico 两次液路及末次抬针开始，覆盖共享、独立来源和后续 Wait 计划。后续动作在初始化前固定，完成提交零发送，物理资源、库存、预算保持原值，并完整重放。

主要路径覆盖未抬针或循环未完成、非空针筒、错误安全高度、泵停止未知及 WATER 依赖失配；私存和合法哈希重放拒绝结果、液路完成动作、任务交接与来源篡改。另验证完成事件绑定、同内容去重、旧候选、同步可见性与失败及恢复后拒绝。

[独立连续驱动](<standalone-clean-driver.md>)已返回未完成 Done，由调用方提交本收尾。[单 Clean 服务受理](<service-clean.md>)已使用本入口完成父收尾；[正式运行时](<runtime-clean-service.md>)已显式发布 single_clean。
