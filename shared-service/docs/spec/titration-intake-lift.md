# 滴定取液后的安全抬针

## 范围及捕获

承接[来源取液泵](<titration-intake-pump.md>)的Aspirate/LiftAfter，通过原定位核心将Z抬至安全高度0，成功后父仍为Aspirate、传输进入Done。选量、完整确认量、结算后库存版本、固定视觉会话、项目资源和零目标预算占用保持。[首次目标准备](<titration-target-preparation.md>)以零选量、零预算预留构造目标机械传输，视觉窗口由后续入口承接，正式服务仍为8类。

TitrationSourceContext新增createIntakeLift，限定Aspirate且confirmed_steps=selected_steps；原create/createAspirate保持confirmed_steps=0。内部捕获共用Running、动作身份、固定初值预算与项目资源、来源/批次/标定及选量范围校验。

TitrationIntakeLiftContext浅继承来源上下文，create限定LiftAfter，createDone限定Done，分别消费已确认取液捕获。任务无暂停、取消、在途或完成，固定初值中的窗口、段、补取和清洗仍为空。

## 实时前提

液路、内容、针筒位置及停止须已知，设备无未决影响，针筒停止、资源版本有效，完整intake依赖匹配设备并保留取液结算后的库存捕获。内容来源和批次匹配传输且不超过固定容量；从内容精确减去确认脉冲的固定标定名义体积，差额须非负且不足一个完整标定脉冲，表示取液前空内容或分数余液，允许等价有理数表示。

物理依据未知返回锁定DeviceUnknown；已知内容、停止或依赖失配返回普通PreconditionFailed；针筒版本缺失返回DeviceNotReady。结构、阶段和确认量失配抛TransferPositionError。

## 运动及持久化

复用nextTransferPosition的LiftAfter规则，Z参考、能力、通信、许可、模式、行程及参数由原核心核对。非零运动生成MZ；已在0且停止未知生成MZ0；已在0且已停止生成单任务position_advance，允许缺Z运动版本。本入口query保持未支持。

成功候选增加父node_index并进入传输Done。TitrationIntakeLiftReservation复用原PositionUnit及任务/设备两实体替换，预留保存完整下一进度及两级在途，Z退为未知候选；完整成功事实刷盘后，结算清空在途、刷新取液依赖并应用登记后的管理意图。库存、针筒资源、内容及液路保持。暂停后恢复使用原传输完成结果进入目标准备。

prepareTitrationIntakeLiftAdvance复用原单任务进度候选。私存预留、成功结算、零位移推进及重放由同一定位工厂从当前实体重算，沿原事件格式。预留同步前零发送；UNKNOWN和同步失败保留已发布预留、确认内容和库存并阻塞；正式恢复中断任务、保留内容候选并拒绝旧抬针结算。

## 静态装配及验证

新增actions/titration-intake-lift.ts、tasks/titration-intake-lift-transition.ts、titration-intake-lift-advance.ts和titration-intake-lift-executor.ts。完整TitrationStage定位工厂表仅Aspirate增加抬针，Source仍为原来源定位。执行器浅继承PositionExecutor，独立scope限定Aspirate/LiftAfter、当前版本、动作身份、传输节点及vision_session_id。

新增tests/fixtures/titration-intake-lift.ts及tests/application/titration-intake-lift.test.ts、titration-intake-lift-executor.test.ts，重点验证：

- 真实完整取液后抬至0并进入Aspirate/Done，空/半纳升余液、200000/199999选量及完整确认量、575nL零已用预留预算、资源、会话、库存和液路保持；等价分数及零位移推进、停止未知MZ0。
- 内容不足、错来源、差额达到一个脉冲或超容量、确认量失配、旧依赖或未知状态拒绝/暂停；错误身份、UNKNOWN或实体变化拒绝结算。
- 独立Worker串联真实检查、准备、来源定位、阀和泵后抬针并整链重放/幂等。同步前零发送、错误版本/节点/会话及来源/其他动作scope拒绝、合法结构/哈希篡改私存和重放拒绝、两阶段同步失败、UNKNOWN及正式恢复旧结算拒绝。

主Agent统一运行npm run typecheck、npm run generate（含构建）、npm run lint；定向运行新两份测试、titration-intake-pump-executor.test.ts及dropwise-intake-lift-executor.test.ts。Vitest按文件使用`node --max-old-space-size=8192 node_modules/vitest/vitest.mjs run <文件> --pool=forks --maxWorkers=1 --execArgv=--max-old-space-size=8192`。

先独立提交方案再编码。关键验证从第1轮计数最多3轮，第三轮仍失败须暂停协商。保留用户文件和旧数据，M1-G2全部验收后暂停人工审查。用户待决事项：无。
