# 模拟恢复状态候选实现

[prepareSimulationRecovery](<../../src/application/recovery/prepare-recovery.ts>)将重放后的实体转换为恢复候选。输出包含完整替换值及待关联的操作 ID。状态规则见[恢复候选规格](<../spec/state-projection-commits.md>)。

## 输入与转换

[输入模型](<../../../contracts/src/recovery-input.ts>)只供服务内部装配使用。[恢复上下文](<../../src/application/recovery/recovery-context.ts>)验证实体身份和唯一性，再复制并冻结输入。上下文筛选未结束任务，建立来源到操作的索引，并合并原未知影响。

[物理状态转换](<../../src/application/recovery/physical-recovery.ts>)复用原物理模型的证据字段。已知值移入候选；已有未知值保留原原因和候选。具体值类型分别保持布尔、脉冲、参考类别或针筒内容。

[设备转换](<../../src/application/recovery/device-recovery.ts>)遍历已验证的完整资源与能力集合。通信和协议版本失效，液路跳过依据清空。主机版本和存储版本分别增加。

[任务与库存转换](<../../src/application/recovery/entity-recovery.ts>)保留预算、预留和原进度。任务中断使用不早于原更新时间的终态时间。库存仅转换有来源影响、预留或未知占用的条目。

候选按设备、任务 ID、库存 ID 排序。恢复事件 ID 由调用方预先分配，[恢复提交](<recovery-commit.md>)使用相同的实际日志事件 ID。候选构造不提交日志。

## 验证

[恢复候选验证](<../../tests/application/recovery-state.test.ts>)包含 8 项测试。

- 在途 UV 转为 interrupted，保留 500 步预算和 8750 nl 来源预留。
- 等待暂停中断、终态保持和允许操作清空。
- 已处置历史单元不重新引入操作，已有未知占用继续保留。
- 输入隔离、来源缺失、版本耗尽和时钟回退。

[真实 Worker 验证](<../../tests/persistence/simulation-journal-replay.windows.test.ts>)从发布入口重建已完成的 UV，再保存恢复候选。第二次重建时，原任务终态保持，设备旧位置 500 步保存在候选中。原记录前缀和设备操作保持原值。

8 项候选测试及真实 Worker 验证通过。恢复记录校验、业务匹配和写入重放见[恢复提交实现](<recovery-commit.md>)。已验证实体与索引通过[状态交接](<recovery-handoff.md>)装入新写入器。核对案例等待后续接入。
