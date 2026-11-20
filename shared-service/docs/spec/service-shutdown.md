# 管理停机

## 受理

`POST /v1/service/shutdown` 接受 `service_instance_id`、`request_id` 和非空 `reason`。只有 `management` 用途可以提交。实例校验、请求去重和响应包络复用业务写入口。成功响应为 HTTP 202，结果包含 `status: accepted`，表示本实例已接受退出请求。

受理与任务提交、任务控制、项目创建及人工核对共用应用串行边界。检查依次核对未结束任务、设备在途操作、未解决设备影响及待结算写入。冲突返回 HTTP 409 和当前阻塞对象。恢复状态不可核对时返回服务不可用。相同请求 ID 和内容在本实例可查询时沿用原结果。

通过检查后，在串行边界内关闭业务写入受理，再发布响应。HTTP 响应发送完成后触发原运行时退出流程。运行时排空已受理的操作，关闭连接与资源，撤销本实例发现记录并释放目录锁。操作系统退出信号仍使用原退出流程。

## CLI

`service stop --runtime <目录> --service-instance-id <UUID> --reason <原因>` 使用管理凭据提交请求。可指定 `--request-id`。受理后，CLI 在有界时间内核对原目录身份并探测独占锁，取得锁后立即释放，再返回成功。目录身份变化、锁探测错误或等待超时返回失败并保留受理信息，供调用方核对原请求。

## 验证

- Windows 正式 CLI 验证未结束任务返回冲突，实验继续运行。实验结束后，管理停机返回受理，原进程退出并释放目录锁。
- 验证 MCP 用途请求返回 403，旧实例请求返回 409。核对停机与任务提交共用串行边界。
- 运行 `npm run typecheck`、`npm run generate`、`npm run lint`，以及 `node --max-old-space-size=8192 node_modules/vitest/vitest.mjs run shared-service/tests/service/service-run.windows.test.ts -t '管理停机' --pool=forks --maxWorkers=1 --execArgv=--max-old-space-size=8192`。
