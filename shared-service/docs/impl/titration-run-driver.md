# 滴定运行驱动

运行驱动从已受理任务启动，使用同一视觉绑定交付每个持久化加液窗口。服务用当前窗口补齐段请求身份，再调用有限加液驱动。预算耗尽后交给最终判断与收尾驱动。退出时释放视觉绑定。调用方的取消信号可中断视觉请求和最终判断等待。实现见[滴定运行驱动](<../../src/application/tasks/titration-run-driver.ts>)。

真实模拟 Worker 从已受理任务完成两段加液、最终判断、抬针和任务完成。测试核对剂量纪元变更、会话释放及完整日志重放。运行与收尾共 3 项定向测试通过。类型检查通过，lint 有 0 条错误和 210 条警告。见[运行测试](<../../tests/application/titration-run-driver.test.ts>)及[收尾回归](<../../tests/application/titration-finish-driver.test.ts>)。
