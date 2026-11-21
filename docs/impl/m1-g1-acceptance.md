# CLI 与 MCP 集成验证

测试使用管理命令初始化运行目录并启动独立的共享服务。服务装配文件 Worker、认证 HTTP 和模拟 Pico。独立 MCP 进程使用对应凭据连接该服务。集成环境公开 `device_mode=simulated` 和 `hardware_verified=false`。

| 验证入口 | 覆盖范围 |
|---|---|
| [CLI 与服务](<../../shared-service/tests/service/service-run.windows.test.ts>) | 通过安装入口受理任务，查询任务及写请求，关闭服务并检查运行目录状态。 |
| [MCP 与服务](<../../dsh/tests/mcp-runtime.windows.test.ts>) | 经 stdio 受理及查询任务，验证客户端退出后继续执行，重启后读取已保存结果。 |
| [日志 HTTP](<../../shared-service/tests/service/task-log-http.test.ts>) | 读取固定边界内的任务日志，检查分页、任务关联及旧游标失效。 |
| [离线安装包](<../../scripts/test-package.mjs>) | 在独立目录安装 tarball，检查随包运行依赖和两个命令入口。 |

日志读取与恢复实现见[任务日志](<../../shared-service/docs/impl/journal-storage.md#任务日志分页>)。
