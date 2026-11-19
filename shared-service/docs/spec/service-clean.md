# 单独立清洗计划的服务受理

## 范围与能力

ServiceApplication 显式支持只含一条 Clean 的模拟计划。SupportedPlan.SingleClean 公开值为 single_clean；装配方须加入 supported_plans 并提供 clean_factory。工厂接收原串行提交端口和固定快照，返回[独立连续驱动](<standalone-clean-driver.md>)的 execute 入口。默认能力保留 AllWait 与 SingleUv；正式运行时按[清洗运行会话](<runtime-clean-service.md>)显式装配。

请求授权、固定计划、资源准入、登记去重、查询和跨用途实验名额复用应用协调器。增加具体 CleanServiceTaskDriver 并加入 SupportedPlan 完整静态表。服务失败联合纳入 CleanDriverFailure 与有限的 CompletionNotDurable、StorageEpochChanged、StateChanged 结果。

## 受理前纯预检

构造固定受理候选、动作及父节点后，调用 preparePositionAdvance，使用本次设备、时间与父节点验证[Accepted 首次推进](<standalone-clean-start.md>)。预检只构造候选，复核固定废液位、已知精确空针筒、初始依赖和无未决影响；固定资源与预算继续由原任务准入负责，后续机械和液路前提由实际阶段重新复核。

缺失工厂、输入身份或首次推进前提不满足时，在登记前拒绝。预检中的 StandaloneCleanError 转换为 WaterPositionErrorCode.PreconditionFailed；原定位错误沿用完整位置错误映射。共用位置错误提示改为适用于定位动作的文字。预检零工厂调用、零写入和零发送。

## 后台执行与完成

TaskAccepted 刷盘成功后返回固定 Accepted 结果，再创建一个工厂实例。每次调用前从串行提交端口读回任务，使用当前 task_version 及原动作和节点。首次从 Accepted 空进度开始，原首次推进同时发布 Running 与开始时间。

Waiting 使用返回的原 deadline_at 与当前时钟计算剩余时间，在串行提交边界外 sleep。提前醒来时用当前任务版本继续同一实例，驱动保留固定定义与原代次。重复请求返回原受理结果，不创建新工厂。

清洗定位运动、阀、针筒取液泵和双泵 PAR 登记刷盘后接受暂停或取消。控制提交保留在途单元。完整成功结算同时保存设备结果、下一阶段及 `paused` 或 `cancelled`。成功证据缺失时，任务和预留交原故障流程处理。

- [定位结算](<position-effect-commit.md#事实与成功结算>)保存抬针、废液位平移、下针或末次抬针的结果。运行中的纯推进和状态查询沿用各自规则。
- [阀结算](<clean-valve-commit.md>)保存阀输出和液路依据。
- [取液结算](<clean-intake-pump-commit.md>)保存库存、针筒内容和原截止时间。
- [双泵结算](<standalone-clean-parallel-pump.md#执行、私存与重放>)核对两个成员和组终态，再更新库存与液路。

后台保留暂停任务的实验名额和原驱动实例。恢复复核原依赖和代次，从已结算的下一阶段继续当前循环。取液泵进入 Settle，恢复时按原截止时间计算剩余等待。末次抬针进入 Done，恢复时用原定位回执提交父动作收尾。取消保留已确认的设备结果并释放名额。重启沿用原中断恢复规则。

Succeeded 表示未完成 Done。服务读回当前任务和本次设备，以[父收尾](<standalone-clean-completion.md>)构造完成草稿并调用原串行提交端口。提交前须普通可写，捕获当前存储代次；回执须 Durable 或同提交 AlreadyCommitted，回执与当前存储代次一致。提交后读回任务及设备，须等于完成替换值。设备、库存事实继续由原私存全量重算保证。

协调器只有在后台无错误返回且串行读回任务终态时释放名额。首个推进失败、UNKNOWN、驱动失败、收尾失败或异常均结束本次后台执行，通过 task.get.execution_blocked 报告并保留当前名额。完成提交已发布终态但回执代次或实体读回校验失败时，同样保留故障码和名额，查询继续显示已发布任务状态。规则归属[应用协调器](<m1-contracts.md#等待与单-uv-的服务应用>)。失败阶段不自动重试，重复请求仍返回固定受理结果。

## 验证与交付

新增 tests/fixtures/service-clean.ts，从实际 AT1 和独立 Pico 完成阀、两泵参考与许可准备，初始化设备库存，不预建任务。复用原凭据、请求登记、周期 PING、内存权威日志与受控时钟。新增 tests/application/service-clean.test.ts 覆盖：

- 单 Clean 从 Accepted 完成两次清洗、父完成、精确库存与实体重放；工厂一次创建，受理结果不随任务改变，完成后可受理后续任务。
- 原期限等待期间查询、重复请求、跨用途名额及提前醒来；同一实例继续原期限。
- 受理同步前零工厂调用和零运动；默认能力、缺失工厂及非空针筒在登记前拒绝。
- 首次推进同步失败、双泵 UNKNOWN、父收尾同步失败保留原阶段与名额；完成已发布后回执代次或设备读回失配保留有限故障码和名额。重复请求不重启，已发布任务状态保持真实值。

运行类型检查、构建及 Schema 生成、lint，回归原 ServiceApplication、单振荡服务及独立启动。逐文件使用：

```powershell
npm run typecheck
npm run generate
npm run lint
node --max-old-space-size=8192 node_modules/vitest/vitest.mjs run shared-service/tests/application/service-clean.test.ts --pool=forks --maxWorkers=1 --execArgv=--max-old-space-size=8192
```

先单独提交方案，再编码和提交实现；保留用户改动及旧运行数据。关键验证从第 1 轮计数，最多 3 轮。完成后继续正式运行时、CLI/MCP 和完整包验收。
