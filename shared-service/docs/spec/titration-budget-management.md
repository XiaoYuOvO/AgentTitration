# 滴定预算管理入口

MCP 和管理用途可提交滴定预算修订，也可恢复本实例内修订后的任务。请求使用[通用任务管理规则](<../../../docs/spec/request-consistency.md>)。任务须仍占用当前实验名额，前一次滴定驱动已退出并释放视觉绑定。

- `POST /v1/tasks/:task_id/budget-revisions` 保存现场声明和追加量，返回修订后的任务版本、计划修订、进度序号和暂停状态。本增量支持省略 `resume_after_revision` 或传 `false`。一并修订和恢复按[视觉契约](<../../../docs/spec/vision-collaboration.md#人工预算修订>)另行接入。
- `POST /v1/tasks/:task_id/resume` 使用原控制请求，增加一对仅供滴定恢复使用的 `expected_plan_revision` 和 `pause_id`。全等待任务沿原字段处理。滴定恢复先检查机械与预算条件，再按[恢复规格](<titration-budget-resume.md>)持久开窗，最后启动加液驱动。视觉就绪失败时，任务保持原暂停。
- 两个入口使用任务管理权限、目的与请求 ID 去重、实例检查和串行提交。任务或请求版本变化时，服务使用当前实体核对结果。驱动任务可在客户端退出后继续。重启恢复的中断任务不适用本入口。

应用与 HTTP 验证覆盖权限、重复请求、暂停前提，以及耗尽预算后修订、恢复并完成滴定。CLI 和 MCP 参数映射分别由客户端规格维护。
