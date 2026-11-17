# 滴定来源针筒取液

## 范围及当前前提

承接[来源取液阀](<titration-intake-valve.md>)发布的Aspirate/Pump，复用原针筒取液三实体预留、发送、完整成功结算及重放。成功后父仍为Aspirate，传输进入LiftAfter，confirmed_steps等于selected_steps。[取液后安全抬针](<titration-intake-lift.md>)承接至传输Done，目标定位及视觉窗口由后续入口承接，正式服务仍为8类。

TitrationSourceContext新增createAspirate，原create继续限定Source。内部捕获按入口限定Source或Aspirate；固定会话、预算、资源、空段/窗口、来源和选量前提共用原校验，confirmed_steps仍为0。

TitrationIntakePumpContext消费createAspirate，仅接受TransferStage.Pump；来源结构错误映射WaterPumpError.InvalidState，实时前提不足为PreconditionFailed。允许空针筒或同来源同批、不足一个完整标定脉冲的已知分数余液。选量仍是准备阶段保存的200000/199999等容量、库存和行程约束结果，可超过目标预算，本次不重新选量。

## 命令与精确计量

复用source-intake-pump-support.ts的网格来源命令、库存捕获与精确体积增减，受控SourceContext联合增加TitrationSourceContext。原添加和滴加行为保持。

- 当前设备同步、空闲、armed可信true且无未决影响。XYZ参考有效、位置已知并停止，实际位于固定来源和source.depth_z；针筒能力、参考、位置、停止和版本有效。阀输出等于固定transfer_valve.intake_us，阀版本有效。
- 当前库存唯一、结构有效且已知，无未决影响；实体、来源、批次与版本匹配父依赖。可用量为remaining减reserved。
- amount仅为selected_steps的固定标定名义体积；contents_after为原分数余液加amount，须在容量内。库存预留、扣减和释放仅使用amount，原余液不再次扣库存。
- 正向选量乘资源direction形成带符号PMOVE SYRINGE，复用原speed_raw、operation_timeout_ms、当前位置、终点、max_delta及AT1边界检查。

## 三实体转换

TitrationIntakePumpReservation使用原SyringePumpUnit和intakePumpTransition。成员为task/aspirate、目的地syringe，绑定传输节点、来源/批次、固定标定及带符号位移。

预留保持Aspirate/Pump，保存父、子在途与inflight_unit；针筒位置、板计数、停止和内容退为未知候选。库存仅增加amount占用，remaining、目标预算、会话及资源保持。

成功结算要求当前三实体仍等于预留，完整PMOVE终态的请求/发送/板增量与带符号命令一致，身份、版本和持久化事实链匹配。扣减remaining并只释放本次amount，保留原占用；针筒内容为contents_after，记录固定来源/批次/布局、ActionType.Titrate的SameSource依据，清除旧失效，保留last_completed_action。

结算清空两级在途并刷新设备及库存版本依赖，父node_index加1，TransferStage.LiftAfter、confirmed_steps=selected_steps。575nL等固定目标预算及零used/reserved、固定vision_session_id、项目资源与其他父进度保持原值。

## 静态装配、发送及恢复

IntakePumpAction增加单个Titrate成员；IntakePump工厂新增完整TitrationStage静态表，仅Aspirate装配新取液类。TitrationIntakePumpExecutor浅继承原IntakePumpExecutor，独立scope核对版本、Aspirate、动作身份、传输节点与vision_session_id，库存ID来自父捕获。

预留、意图、登记、观测和结算复用[三实体提交](<intake-pump-effect-commit.md>)，私存和重放由同一工厂从当前实体及原intake_before重算，沿原事件和格式。预留同步前零发送，完整成功前不扣remaining；UNKNOWN和结算同步失败保留已发布的三实体预留及来源占用并阻塞。正式恢复中断任务、保留未知内容候选和待核对库存，旧结算继续拒绝。

## 实现及验证

新增tasks/titration-intake-pump-context.ts、titration-intake-pump-transition.ts和titration-intake-pump-executor.ts，扩展原来源捕获、共用source支持、取液工厂及scope；不新增依赖或公共Schema。

新增tests/fixtures/titration-intake-pump.ts、tests/application/titration-intake-pump.test.ts和titration-intake-pump-executor.test.ts，复用真实来源取液阀fixture和原针筒完整事实fixture。主要验证如下：

- 空内容/半纳升余液选量200000/199999的预留及成功，精确库存只扣新取体积、原占用保留、针筒内容包含原余液，目标预算/会话/资源保持；反向资源命令和有理数标定计量保留原语义。
- 旧库存、量不足、错内容/来源位置/阀/阶段拒绝；部分执行、UNKNOWN或三实体变化拒绝结算。
- 独立模拟Worker从真实Accepted、Inspect、Intake、来源定位和切阀执行PMOVE，完整重放及幂等回执；同步前零发送、错误版本/节点/会话和其他动作scope拒绝、合法Schema/哈希篡改私存及重放拒绝、结算同步失败、UNKNOWN预留，以及恢复后旧结算拒绝。

主Agent统一运行npm run typecheck、npm run generate（含构建）、npm run lint；定向运行新增两份测试、titration-intake-valve-executor.test.ts及dropwise-intake-pump-executor.test.ts。按文件使用`node --max-old-space-size=8192 node_modules/vitest/vitest.mjs run <文件> --pool=forks --maxWorkers=1 --execArgv=--max-old-space-size=8192`。

先独立提交完整方案再编码。关键验证从第1轮计数最多3轮；第三轮仍失败须暂停协商。保留用户文件和旧数据，M1-G2全部验收后暂停人工审查。用户待决事项：无。
