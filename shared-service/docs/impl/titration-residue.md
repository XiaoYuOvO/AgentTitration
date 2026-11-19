# 滴定终点后的余液检查

`JournalWriter.checkTitrationResidue` 用已持久化的完成结论和当前设备重算候选。已确认停止且针筒为空时进入 `PostClean`。有可信余液时保留终点并暂停。停止或内容未知时锁定暂停。日志同步后才发布任务状态，预算、库存和设备状态沿用原值。见[余液检查实现](<../../src/application/tasks/prepare-titration-residue.ts>)。

39 项定向测试通过。真实模拟 Worker 覆盖精确零余量和 1/2 nL 余液。候选测试核对停止未知时锁定，持久层拒绝与当前设备证据不符的候选。两条真实分支均通过完整日志重放。类型检查、构建和 194 份契约生成通过，lint 有 0 条错误和 202 条警告。见[持久化测试](<../../tests/persistence/next-vision-window.test.ts>)。
