# 添加首次来源取液准备持久化

[prepareAddIntakeCommit](<../../src/application/tasks/add-lifecycle-draft.ts>)按[准备提交规格](<../spec/state-projection-commits.md>)装配单任务草稿。add_lifecycle_committed 的取液操作为 prepare_intake，原首次选量和来源门禁由 prepareAddIntake 复核。[来源定位](<add-source-position.md>)承接准备后的 lift。[来源取液](<add-intake-pump.md>)及抬针完成后，通过[目标批次准备](<add-target-preparation.md>)预留目标预算。

## 契约与原候选

[添加生命周期契约](<../../../contracts/src/add-lifecycle-commit.ts>)为取液分支固定 AddLifecycleOperation.PrepareIntake。完整联合还包括目标准备分支，运行校验按静态操作表选择具体 Schema。闭合草稿只接受一个任务变化，输入事实与结算键为空。payload 保存父子节点、设备和药品库存的预期版本及本次时间。

应用入口核对原父节点，调用原纯准备候选，并固定任务、动作及操作关联。原生单元、通信代次、Pico 编号和成员下标均从关联中移除。输出经 Schema 校验后深复制冻结。

## 私存重算与发布

[私存匹配器](<../../src/infrastructure/persistence/business-add-lifecycle-matching.ts>)以静态表装配 PrepareIntakeMatcher。匹配器先读取原任务、指定设备及药品库存。设备和库存存储版本匹配后，匹配器用私存全部库存重算完整草稿。

完整比较覆盖选量、预算、来源依赖和替换后的任务。客户端修改读取副本中的同版本余额，也不能替换私存选量依据。校验失败不追加记录或发布实体。

[业务状态表](<../../src/infrastructure/persistence/business-commit-state.ts>)将新检查接入原提交队列。同步成功前保持旧 Source 任务可见，成功后只发布准备后的任务。设备、库存和预算保持原值。同内容重试返回原回执，排队的其他旧候选拒绝。

## 重放与恢复

[模拟 Codec](<../../src/infrastructure/persistence/simulation-journal-codec.ts>)和[重放入口](<../../src/infrastructure/persistence/simulation-journal-replay.ts>)增加具体事件处理器。重放继续调用 BusinessCommitState.prepare，并采用相同私存匹配。合法哈希的篡改记录不能推进任务。

正式恢复后，任务为 interrupted。已提交的批次准备量与零预算占用保留，未提交的旧候选不能继续发布。使用恢复后的当前实体也不能重新准备已中断任务。

## 验证入口

[准备提交测试](<../../tests/persistence/add-intake-commit.test.ts>)复用[来源准备存储夹具](<../../tests/fixtures/add-intake-store.ts>)。跳过清洗入口从同来源检查取得 Source；清洗入口通过独立模拟 Pico Worker 完成默认清洗链及父进度交接。

测试核对单任务同步发布、完整重放、零新增发送及同内容重试。选量、预算、来源依赖和预期版本篡改均在实时写入与合法哈希重放中拒绝。同版本读取副本伪造余额也不能改变私存依据。

恢复测试覆盖已提交准备量保留和未提交旧候选拒绝。刷新实体后，中断任务仍不能准备。同步测试覆盖同步前的状态、同步失败及旧候选排队。本地任务模式拒绝该事件。

第 2 轮通过 4 个文件、34 项测试，其中添加准备提交新增 9 项。回归覆盖纯来源准备、原加水准备提交及清洗父进度交接。类型检查、构建及 111 份 Schema 生成通过。lint 为 0 条错误、97 条复杂度警告。
