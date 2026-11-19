# 滴定最终判断与收尾驱动

驱动使用服务时钟和当前判断身份结算视觉答复。期限到达后取消等待，并通过专用写入入口提交超时。已确认终点继续执行余液检查，空针筒抬至 Z0 后提交默认动作完成。见[收尾驱动实现](<../../src/application/tasks/titration-finish-driver.ts>)。

两项真实模拟 Worker 测试通过，覆盖及时答复后的完成、超时后的暂停、错误判断 ID 拒绝及完整重放。类型检查、构建和 196 份契约生成通过。lint 有 0 条错误和 208 条警告。见[收尾驱动测试](<../../tests/application/titration-finish-driver.test.ts>)。
