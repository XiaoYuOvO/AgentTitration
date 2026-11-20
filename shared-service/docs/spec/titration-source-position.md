# 滴定首次来源定位

## 范围与前提

承接[来源准备](<titration-intake-preparation.md>)发布的Source/Aspirate/Lift，通过原定位核心完成安全抬针、来源平移及下针，进入Source/Valve。复用原预留、成功结算、零位移推进、新鲜查询、私存重算及重放，无新增事件或依赖。选量可以超过目标预算，定位不重新选量，也不修改预算、库存和液路；完成后由[来源取液阀](<titration-intake-valve.md>)承接。

application/actions/titration-source-context.ts提供浅继承用的受控TitrationSourceContext。当前任务Running，已有开始时间，空暂停/取消/完成/在途；父为未完成Titrate/Source，身份下标匹配，node_index至少2。父与传输无在途；transfer为Aspirate/Source、正selected_steps、confirmed_steps=0，来源位置和source_id同值。原create保持Source范围，createAspirate供[来源取液泵](<titration-intake-pump.md>)使用并限定Aspirate，两者确认量为0；createIntakeLift供[取液后抬针](<titration-intake-lift.md>)使用，限定Aspirate且确认量等于选量。共用固定会话、预算、资源、来源和选量捕获。

复用原initialTitrationProgress及TitrationInspectionContext校验固定会话、修订、请求预算、零已用/预留、完整项目资源及空窗口/段/补取/结论。临时Inspect只作纯校验，Source状态不回退。传输标定、来源批次须与固定快照一致，恰好捕获该来源/库存身份、来源版本及库存版本。选量不超过固定容量可容纳的完整标定脉冲；本次定位保留原准备量，不以目标预算限制。非法结构、身份或固定数据使用原TransferPositionError。

## 决策、预留与查询

未知液路、针筒位置/停止或设备未决影响返回locked DeviceUnknown；已知内容须为空或同来源同批且不足一个完整标定脉冲，内容加原选量不得超过容量。内容或完整intakeDependencyVersions变化普通PreconditionFailed；泵能力、参考、停止或版本不足普通DeviceNotReady。三轴、模式、许可、行程、速度和安全高度由原nextTransferPosition复核。

TitrationSourcePositionContext浅继承来源上下文，仅接受Lift/Move/Lower。成功父node_index加1，保留来源库存依赖，更新传输子阶段；零位移且停止确认可纯推进。TitrationSourcePositionReservation 复用两实体预留与成功事实投影，保存两级在途，成功刷新完整取液依赖并结算已登记的管理意图。恢复沿用[原定位锚点](<position-effect-commit.md#重放与恢复>)。TitrationSourcePositionQueryContext复用原Z/Platform选择器，初始准备提交及后续定位发布均形成查询锚点；缺版本时先保存本次STATE事实再刷新，意图恰好引用原锚点提交。

application/tasks/titration-source-position-transition.ts、query.ts及executor.ts分别提供预留/纯推进、查询、独立来源执行器。PositionAction增加单个ActionType.Titrate；请求沿ActionIdentity<Titrate>包含vision_session_id，独立scope须匹配当前任务版本、动作、父Source、传输节点及该会话。定位工厂按ActionType及完整TitrationStage静态表装配，仅Source受支持，其余保持未支持。

BusinessPositionAnchor将已持久化Titration PrepareIntake纳入初始查询锚点，读取发布后的当前任务和设备，保留原commit/operation/receipt身份。私存与重放使用同一工厂重算，不能通过合法哈希篡改选量、会话、预算或来源依赖。发送顺序仍为预留刷盘、意图、登记、观测及结算；同步失败零发送，UNKNOWN保留未知及两级预留，旧会话/节点/版本拒绝。

## 关键验证与交付

新增两份actions源文件和三份tasks源文件；修改position-reservation、position-execution、position-executor-scope及business-position-anchor。关键测试新增tests/fixtures/titration-source-position-runtime.ts、tests/application/titration-source-position.test.ts及titration-source-position-executor.test.ts，可复用上一轮来源准备与waterPositionRuntime；不复制设备、文件或执行器框架。

测试覆盖三阶段、固定来源和预算/会话、内容/依赖暂停、冻结及Valve拒绝。独立Pico Worker从真实Accepted→Inspect→PrepareIntake开始，覆盖Z=0纯推进及Z非零/版本缺失时从准备锚点先查询Z两条入口，经新鲜平台/Z查询完成至Valve；核对原200000或199999选量、资源包/预算/库存/液路及整链重放。主要故障为sync前零发送、sync故障、UNKNOWN、错误会话/版本/节点/其他动作范围，以及私存和合法哈希重放拒绝篡改。

主Agent统一运行：

```powershell
npm run typecheck
npm run generate
npm run lint
node --max-old-space-size=8192 node_modules/vitest/vitest.mjs run shared-service/tests/application/titration-source-position.test.ts --pool=forks --maxWorkers=1 --execArgv=--max-old-space-size=8192
node --max-old-space-size=8192 node_modules/vitest/vitest.mjs run shared-service/tests/application/titration-source-position-executor.test.ts --pool=forks --maxWorkers=1 --execArgv=--max-old-space-size=8192
node --max-old-space-size=8192 node_modules/vitest/vitest.mjs run shared-service/tests/application/dropwise-source-position-executor.test.ts --pool=forks --maxWorkers=1 --execArgv=--max-old-space-size=8192
node --max-old-space-size=8192 node_modules/vitest/vitest.mjs run shared-service/tests/persistence/titration-intake-commit.test.ts --pool=forks --maxWorkers=1 --execArgv=--max-old-space-size=8192
```

先独立提交方案及原来源边界/导航，再编码；同功能首轮计数、最多3轮，第3轮失败须暂停协商。保留用户文件及旧数据。正式服务保持8类，M1-G2全部验收后暂停人工审查。用户未决决策：无。
