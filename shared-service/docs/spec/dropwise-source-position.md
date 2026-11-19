# 滴加网格来源定位

## 目标与依赖

[来源准备提交](<dropwise-intake-commit.md>)发布 Source/lift 后，通过原取排液定位核心完成安全抬针、网格平移和下针，进入 Source/valve。复用原两实体预留、成功结算、零位移推进、新鲜查询、私存重算及重放。选量、份进度、预算、库存和液路保持原值，随后由[来源取液阀](<dropwise-intake-valve.md>)承接；完整串联见[完整滴加驱动](<dropwise-driver.md>)，正式服务装配见[单滴加运行装配](<runtime-dropwise-service.md>)。

## 当前来源上下文

DropwiseSourceContext 捕获固定定义与当前任务、设备的冻结副本。任务 Running，started_at 已有，finished_at、暂停、取消及在途为空；父和动作均为未完成 Dropwise，身份下标一致，父阶段Source，父与传输在途、清洗子进度为空；deadline遵守[下一份准备期限规则](<dropwise-next-portion.md#准备阶段期限传递>)，定位时原值保留。

传输为 Aspirate，Source 位置与 source_id 同值，selected_steps 为正整数、不超过整动作剩余脉冲，confirmed_steps 为 0。总量、当前份量及累计等式、当前预算遵守[来源准备](<dropwise-intake-preparation.md>)，本次不重新选量。

domain/dropwise-portion.ts 提供纯 dropwisePortionMatches，供来源准备及定位核对同一固定分份等式。参数为已通过边界 Schema 的未完成进度、固定总脉冲和固定份数，返回布尔匹配值；调用方保留各自错误类型。复用原 portionSteps，不改变分配或累计规则。

按固定 source.x/y 唯一匹配 active 网格来源，允许同格位停用历史来源。传输来源、批次、标定与快照一致，恰好捕获该来源和库存身份及版本。唯一预算请求与标定一致，used_steps 等于累计已送量，所有预算预留为 0。来源深度取固定 source.depth_z，再由原位置解析器检查。

## 运行前提与决策

已知内容为空或同来源同批、且不足一个完整标定脉冲，内容不得超过容量。液路、针筒位置或停止依据未知，或设备有未决影响时，返回锁定 DeviceUnknown。内容或完整 intakeDependencyVersions 变化返回普通 PreconditionFailed；针筒能力、参考、停止或版本不足返回普通 DeviceNotReady。

DropwiseSourcePositionContext 浅继承来源上下文，限定传输 Lift、Move、Lower。复用 nextTransferPosition：Lift 抬至安全高度 0，Move 在安全高度平移，Lower 下到固定深度，再进入 Valve。模式、许可、三轴参考能力、速度、行程和版本门禁沿用定位核心。

成功候选增加父 node_index，更新传输子阶段并保留完整来源库存依赖，通过原 DropwiseProgress Schema 后冻结。暂停保留原进度。零位移且停止已确认时纯推进，否则沿原规则预留运动。

## 预留、查询与发送

DropwiseSourcePositionReservation 复用原 PositionUnit、两实体预留及投影。预留同时保存父与传输在途、完整下一进度，并将参与轴标为 operation_unknown；成功结算核对原预留、任务[管理意图](<service-dropwise.md#后台执行与原期限>)、派发身份及原 OK 完整终态，刷新取液依赖并保存任务状态。选量、来源库存元数据和份状态均保留。

DropwiseSourcePositionQueryContext 复用原查询核心：Lift/Lower 缺少 Z 版本时查 STATE Z，Move 缺少平台版本时查 STATE PLATFORM。已持久化的 Dropwise PrepareIntake 也发布初始定位查询锚点，保存本次 operation_id、commit_id、回执及发布后的任务和当前设备快照。初始 Lift 可在运动前使用该锚点查询缺失的 Z 版本；定位结算、纯推进和查询刷新继续更新锚点。

查询复核来源与针筒前提，当前任务、设备须与锚点同值，操作和提交身份须匹配；发送意图、登记及观测须依次位于锚点之后，发送意图恰好引用该锚点提交。刷新后保留完整取液依赖及原阶段。来源准备仍由完整私存重算保证，定位预留、纯进度和查询刷新从同一工厂重算，合法哈希不能绕过来源与份状态核对。

定位工厂按 ActionType.Dropwise 和完整 DropwiseStage 静态表分派，Source 使用本模块的来源定位工厂；其他阶段由各自定位模块负责，完整串联见[完整滴加驱动](<dropwise-driver.md>)。PositionAction 包含单个 Dropwise 成员；本模块的定位与查询执行器使用独立来源范围，核任务版本、父阶段、动作身份与传输节点。

发送顺序沿用预留刷盘、发送意图、登记、观测、成功结算。同步前零发送，存储失败阻止发送；UNKNOWN 或未持久化终态保留预留并阻塞执行器。恢复后旧候选继续由原任务状态、版本及在途门禁拒绝。

## 结构与验证

实现分别位于 application/actions/dropwise-source-context.ts、dropwise-source-position.ts，以及 application/tasks/dropwise-source-position-*。静态接入只修改 position-reservation.ts、position-execution.ts 和 position-executor-scope.ts，持久化复用原工厂，无新增事件或依赖。

关键纯测试覆盖三阶段、固定网格和深度、完整依赖、分数内容、份与预算失配及暂停。独立模拟 Pico Worker 从真实 Accepted 检查和来源准备提交开始，覆盖 Z=0 时的纯抬针推进，以及 Z 非零且版本缺失时从来源准备锚点先查询 Z 再运动两条入口；经平台及 Z 新鲜查询完成至 Valve，核对预算、库存、液路、份状态和整链重放。

故障测试覆盖同步前零发送、同步失败、UNKNOWN 终态、旧版本和节点范围，以及篡改来源依赖或份状态在私存及合法哈希重放中拒绝。回归原滴加准备、添加与加水定位。运行 npm run typecheck、npm run generate、npm run lint；Vitest 按文件执行 `node --max-old-space-size=8192 node_modules/vitest/vitest.mjs run <测试文件> --pool=forks --maxWorkers=1 --execArgv=--max-old-space-size=8192`。

先单独提交方案再编码，本功能关键验证从第 1 轮计数，最多 3 轮，保留用户变更与旧运行数据。
