# 可信视觉就绪记录实现

按[就绪记录规格](<../spec/vision-ready-observation.md>)把当前有效的会话结果刷盘为vision_ready_observed，保持任务、设备、预算及空窗口。历史记录为后续窗口提交提供原event_id，实时绑定仍须在提交前复核。

## 写入与校验

[日志契约](<../../../contracts/src/vision-ready-observation.ts>)固定完整VisionReady及任务/动作/视觉会话关联。[专用写入口](<../../src/infrastructure/persistence/journal-writer.ts>)通过原型ready方法读取[会话](<../../src/application/tasks/titration-vision-session.ts>)的ECMAScript私有状态和私有校验方法；伪造原型、普通同名属性及实例方法覆盖不能构成就绪。排队前捕获结果，进入串行队列后重新核对。

[私有就绪索引](<../../src/infrastructure/persistence/vision-ready-ledger.ts>)从[业务状态](<../../src/infrastructure/persistence/business-commit-state.ts>)实际实体映射重建受控Vision/Done和完整binding，复核固定项目、预算、机械和服务实例。追加并同步成功后才发布ready/receipt；同绑定仍有效且内容相同返回原回执，内容冲突拒绝。

## 重放、恢复与诊断

[日志验证器](<../../src/infrastructure/persistence/vision-ready-journal-validator.ts>)核对严格结构、日志头实例及关联字段；[模拟codec](<../../src/infrastructure/persistence/simulation-journal-codec.ts>)装配该具体验证器。[完整重放](<../../src/infrastructure/persistence/simulation-journal-replay.ts>)使用独立处理器和同一私存重算，成功后推进边界。通用设备事实与业务提交联合仍排除该事件。

readVisionReady按绑定查询原记录，readLatestVisionReady按任务查询最后发布记录；两者返回独立副本，均属于历史查询。索引fork深复制记录及回执，正式恢复保留历史，恢复门及中断/物理失效后的实际实体复核继续拒绝旧会话。同步故障保持旧索引、实体和持久边界，并沿用原写入器故障阻塞。

日志可按event_id、服务实例、task_id、action_id、vision_session_id及binding_id关联；原进度位置、实体版本和项目hash保存在绑定中。观察事实本身不推进任务或发布dose_epoch。

## 验证

[持久化测试](<../../tests/persistence/vision-ready-observation.test.ts>)使用[两条真实Worker机械前缀及就绪夹具](<../../tests/fixtures/vision-ready-observation.ts>)，其余场景从原日志公开事实和业务入口重建相同字节前缀。覆盖幂等、真实会话与伪造原型隔离、私存实体复核、同步门与故障、历史/最新索引、合法结构与哈希篡改，以及正式恢复。

第二轮3个文件共30项通过：持久化12项、原视觉会话12项、发布时序6项。类型检查、构建及169份契约生成通过；lint为0错误、181条既有警告，无新增。独立审查发现的原型对象与普通同名状态伪造问题已通过ECMAScript私有成员修正，并由2项新增攻击回归验证；两条真实Worker入口、同步故障、篡改重放和正式恢复均通过。

[首次窗口提交](<vision-window-commit.md>)已消费原就绪事实并在队列内复核当前绑定，同步后发布窗口及任务。下一步接入窗口内有限加液段；正式服务仍为[8类装配](<service-start.md>)，M1-G2尚未完成。
