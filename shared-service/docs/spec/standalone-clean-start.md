# 独立清洗从 Accepted 原子启动

## 范围与发布

为[独立连续驱动](<standalone-clean-driver.md>)补齐首动作 Accepted 空进度入口。启动复用原 position_advance：在内存中建立 Running/Inspect 候选，按原检查推进至 Lift，同一次单任务替换保存 Running、started_at 与首次进度。设备、库存、预算保持原值，命令尚未发送。沿用原日志和公开 Schema。

开始候选只供本次决策使用。首次推进同步前仍查询到 Accepted、空进度、空开始时间；同步成功后原驱动读回 Lift，继续首次定位、全部循环与末次抬针，调用方再提交父收尾。同步失败保留原实体并阻塞后续发送。

## 纯启动候选

initialStandaloneCleanTask 放在 application/tasks/standalone-clean-start.ts。调用方先使用 ValidatedTaskDefinition 固定并核对当前任务，再提供设备、父节点 UUID 和本次时间。已有 Running 入口保持原行为。

Accepted 只允许首动作且固定动作为 Clean，空进度、空开始及完成时间，无暂停、取消意图和在途。节点须为 UUID，时间须为有效安全整数。

候选保持任务存储版本、task_version、progress_seq 及固定数据；状态为 Running，开始时间取本次时间。父进度固定 Standalone、Inspect、未完成，node_index/cycle_index 为 0，次数来自固定动作，废液位来自 standalone_clean 配置，空 pending/deadline，初始依赖为 intakeDependencyVersions(device, [])。首次推进复用原 Inspect 决策，发布 Lift/node_index=1，任务存储版本、task_version、progress_seq 各加 1，开始时间与 updated_at 使用提交时间。

## 请求、工厂与私存重建

PositionExecutor 的 advance 请求将原 identity.node_id 提供给既有 PositionTransitionInput.parent_node_id。独立初始定位身份范围允许上述 Accepted 任务、正确动作身份及当前 task_version；查询仍要求已有合格进度。Accepted 的纯推进工厂选择独立首次定位工厂，具体 builder 在固定定义检查后构造启动候选，再调用原初始定位和推进构造器。直接运动和查询继续按各自前提拒绝 Accepted。

独立驱动上下文使用相同纯候选进行首次决策，保留原 Accepted 版本。首次入口的已分类定位错误映射为 InvalidState。每步读回与等待续用继续核对固定定义、存储代次、通信代次及发布版本。

positionAdvanceMatches 从替换父进度读取 node_id，提供给原工厂，并以当前私存 Accepted 任务、设备及原载荷时间重建全部草稿。父节点由本次调用选择；开始时间、初始阶段、循环、依赖及全部替换值须与重算一致。已有 Running 推进忽略该初始化字段，原行为保持。合法哈希重放采用相同校验，不依赖预写 Running 记录。

## 验证与结构

新增 tests/application/standalone-clean-start.test.ts，实际 AT1 与独立模拟 Pico 从正式 TaskAccepted 空进度开始，验证：

- 完整两次液路、原期限等待、末次抬针及调用方父收尾；首次记录是原位置推进，开始与 Lift 同时发布，完整任务设备库存重放一致。
- 首次推进同步前保持 Accepted 和零发送，成功后继续；同步失败保持原值且阻塞后续调用。
- 旧任务版本、错误动作身份及非法父节点在写入和发送前拒绝。
- 开始时间、循环、节点下标及完整依赖的篡改在私存与合法哈希重放拒绝，同内容重试和旧候选遵守原回执规则。

共享运行夹具增加 accepted_only 可选项，默认路径保持原值。回归独立连续驱动、位置纯推进及振荡启动。运行：

```powershell
npm run typecheck
npm run generate
npm run lint
node --max-old-space-size=8192 node_modules/vitest/vitest.mjs run shared-service/tests/application/standalone-clean-start.test.ts --pool=forks --maxWorkers=1 --execArgv=--max-old-space-size=8192
```

遵守[项目约定](<../../../AGENTS.md>)：方案和代码分开提交；关键验证从第 1 轮计数，最多 3 轮；保留用户改动及旧运行数据。[单 Clean 服务受理](<service-clean.md>)显式装配纯预检、连续驱动和父收尾；正式运行时另行装配。
