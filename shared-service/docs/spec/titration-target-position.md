# 滴定目标管定位与新鲜查询

## 范围与固定前提

承接[首次目标准备](<titration-target-preparation.md>)的Target/Lift，通过原定位核心依次抬针、目标平移和下针，进入Target/Valve。目标传输selected_steps=confirmed_steps=0，预算保持零预留；实际加液由后续视觉段决定。固定视觉会话、项目资源及空窗口/段/补取/结论保持，[目标排液阀](<titration-dispense-valve.md>)承接至Vision/Done，视觉窗口由后续入口发布，正式服务仍为8类。

新增actions/titration-target-context.ts提供受控TitrationTargetContext，与tasks下首次准备上下文职责不同。当前任务Running、已开始、未结束，无暂停/取消/在途；父未完成Titrate/Target，动作身份和下标匹配，node_index至少2，两级pending为空。传输为Dispense/Target，目标管匹配固定动作，零选量/确认量，固定SYRINGE标定一致。

复用initialTitrationProgress及TitrationInspectionContext重建固定父初值，除当前阶段、节点位置、依赖和传输之外保持同值，复核固定预算、零已用/预留和完整项目资源。来源为固定source.x/y唯一active网格项，传输来源/批次匹配；依赖为空或唯一匹配来源/批次/配置版本及库存身份，完整取液后保留结算库存版本。

## 实时前提与定位

液路、针筒内容、位置或停止未知，或有未决影响，返回锁定DeviceUnknown。针筒/阀版本、参考、能力或motion配置不足为DeviceNotReady。已知未停止、针筒位置越界或完整intake依赖失配为PreconditionFailed。内容须同来源同批、容量内且至少包含一个完整固定标定脉冲；零传输选量不代表允许空针筒。库存不重新查询或选取，定位不预留目标预算。

目标请求使用固定target_tube和原布局深度。通信、许可、模式、XYZ参考/能力、行程和运动参数沿nextTransferPosition核对。TitrationTargetPositionContext浅继承目标上下文，仅接受Lift/Move/Lower，成功按Lift→Move→Lower→Valve推进，父node_index加1且保持Target，刷新完整intake依赖并经TitrationProgressSchema冻结。

## 预留、查询与发送

TitrationTargetPositionReservation复用PositionUnit和两实体替换，预留保存完整下一进度及父子在途，参与轴退为未知候选；完整成功事实匹配并持久化后，结算清空在途、更新设备和依赖，并应用登记后的管理意图。恢复沿用[原定位锚点](<position-effect-commit.md#重放与恢复>)。已确认停止的零位移用单任务position_advance，停止未知时发送原零步运动。预算、内容、液路和来源库存原值保留。

TitrationTargetPositionQueryContext通过完整定位阶段子集表选择查询：Lift/Lower缺Z版本时STATE Z，Move缺平台版本时STATE PLATFORM。核对相同目标、固定预算、内容和依赖，仅刷新设备及任务依赖，阶段和来源捕获保持。首次PrepareTarget已作为位置锚点，非零Z缺版本可直接从准备提交查询；后续运动、零推进和刷新沿原锚点。

完整TitrationStage定位表的Target装配新工厂，Source和Aspirate保持原行为。TitrationTargetPositionExecutor和QueryExecutor浅继承原核心，独立scope匹配Target、当前任务版本、动作身份、传输节点及vision_session_id。私存预留/结算/零推进/查询和重放均由同一工厂重算；原事件与格式保持。

预留同步前零发送，登记与原观测分别保存。同步失败或UNKNOWN保留原两级预留、内容和库存并阻塞。正式恢复中断任务、保留零预算占用和原内容候选，旧定位候选拒绝。

## 代码与关键验证

新增actions/titration-target-context.ts、titration-target-position.ts及tasks/titration-target-position-transition.ts、query.ts、executor.ts；仅扩展原定位工厂和scope，沿原生枚举、具体类静态表、受控上下文和浅继承，无新增依赖或公共Schema。

新增tests/fixtures/titration-target-position.ts和tests/application/titration-target-position.test.ts、titration-target-position-executor.test.ts。关键验证包括：

- 三阶段运动、布局目标深度、零位移推进和未知停止零步运动，直接余液与完整取液两条入口、空或唯一来源捕获；零选量/预算、会话资源、内容库存和冻结捕获保持。
- 空内容、错来源/批次、选量或预算非零、固定初值/项目资源、旧依赖或未知状态拒绝/暂停；原Source和IntakeLift scope隔离。
- 独立Worker从真实检查/目标准备或完整取液抬针/目标准备完成查询定位至Valve；非零Z缺版本从PrepareTarget查询，整链重放。覆盖错误version/node/vision及其他scope、同步前零发送、同步故障、UNKNOWN、错误查询锚点、合法Schema/哈希篡改预算/会话/选量/来源依赖在私存和重放拒绝。

主Agent统一运行npm run typecheck、npm run generate（含构建）、npm run lint；Vitest按文件forks、单Worker、8GiB堆上限运行新两份测试、titration-target-commit.test.ts与dropwise-target-position-executor.test.ts。先独立提交方案再编码，同功能最多3轮关键验证。保留用户文件和旧数据，M1-G2全部验收后暂停人工审查。用户待决事项：无。
