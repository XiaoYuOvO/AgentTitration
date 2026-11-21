# 添加后置清洗首次取液与原期限等待

[后置取液发送器](<../../src/application/tasks/post-clean-intake-pump-executor.ts>)按[后置取液与等待规格](<../spec/liquid-path-and-cleaning.md>)承接 PostClean/aspirate。完整取液后确认清洗液内容和库存，进入 Settle 并保存期限。原期限到期后，等待入口只发布任务至 DispenseValve。

## 取液前后上下文

[PostCleanContext](<../../src/application/actions/post-clean-position.ts>)共用固定添加身份、全量、唯一标定预算、合法循环及废液位校验。create 保留首次定位的药品来源和空期限。createIntake 按[循环交接规则](<post-clean-cycle.md>)选择原药品或清洗液来源，重复取液须复核当前库存版本。createFilled 只接受 Settle、非空期限和固定清洗液来源。

[清洗取液上下文](<../../src/application/tasks/clean-intake-pump-context.ts>)的 create 和 createPost 分别选择前置与后置配置。选定参数后，共用液路、针筒、位置、阀输出、库存和行程检查。后置命令使用 post_clean.aspirate 的量和速度，名义量按 SYRINGE 标定计算。

## 三实体与原截止时间

[清洗取液预留](<../../src/application/tasks/clean-intake-pump-transition.ts>)增加 createPost，共用原单元、三实体预留和终态结算。预留捕获清洗液库存并增加占用，设置两级在途和未知针筒候选。单元及进度的来源依赖切换到清洗液。

完整成功扣减清洗液库存并释放本次占用，确认精确内容和来源。last_source 更新为清洗液，旧 skip_basis 撤销。已送量、添加预算和药品库存保持原值。

上下文保存本次固定清洗策略。结算使用该策略的 before_dispense_wait_ms 加原 now_ms，保存唯一 deadline_at。单元预告的下一进度保持空期限，实际成功结算生成期限。

[静态取液工厂](<../../src/application/tasks/intake-pump-reservation.ts>)为 PostClean 装配专用类。[后置发送作用域](<../../src/application/tasks/intake-pump-executor-scope.ts>)限定 PostClean/Aspirate，库存选择固定 syringe_clean。原私存基值及事实匹配通过该工厂重算预留与结算。

## 等待与重放

[等待候选](<../../src/application/tasks/clean-wait.ts>)保留显式前置和后置入口，共用已知内容、库存依赖和原期限检查。未到期返回原期限，保持实体与日志原值。到期只更新任务，清空期限并进入 DispenseValve。

[等待工厂](<../../src/application/tasks/clean-wait-factory.ts>)使用完整 AddStage 表和具体类，选择前置、后置或未支持入口。[私存匹配器](<../../src/infrastructure/persistence/business-clean-wait-matching.ts>)通过该工厂重算整个草稿。完整重放使用相同工厂及原记录时间。

[后置等待发送器](<../../src/application/tasks/post-clean-wait-executor.ts>)浅继承原等待执行器，通过受控决策方法选取后置入口。原前置入口继续拒绝后置任务。准备失败普通拒绝，提交或存储授权失败阻塞实例。等待零发送。

## 验证入口

[候选测试](<../../tests/application/post-clean-intake-pump.test.ts>)使用独立后置参数 10000 脉冲、速度原始值 900 和等待 750 ms。测试核对 250000 nl 清洗液、精确占用释放、原期限和已用预算。库存断言计入前置清洗已经扣除的 5 ml。

[发送及持久化测试](<../../tests/application/post-clean-intake-pump-executor.test.ts>)通过[独立模拟夹具](<../../tests/fixtures/post-clean-intake-pump.ts>)串联实际添加、后置定位、阀、取液及等待。默认路径保留完整前序事实。独立配置路径在初始化前固定配置，并从声明的后置检查状态执行真实定位、切阀、取液和等待。

独立配置测试核对实际命令、清洗液量及 750 ms 原期限，再完整重放。取液预留和结算分别篡改预算、库存、来源、内容和期限，私存及合法哈希重放均须拒绝。等待另行验证提前推进、预算和来源篡改。

故障测试覆盖预留同步前零发送和取液两阶段同步失败。UNKNOWN 和正式恢复均保留库存占用。恢复后的实体拒绝旧结算。等待另行覆盖同步失败和恢复后旧候选拒绝。添加已用预算保持原值。

后置候选及发送测试共 15 项。[后置排液阀验证](<post-clean-dispense-valve.md#验证入口>)同时回归取液、原期限等待及前置清洗流程。

[后置排液阀](<post-clean-dispense-valve.md>)已承接 DispenseValve。[循环交接](<post-clean-cycle.md>)已串联后续液路。[父动作收尾](<add-completion.md>)承接末次抬针后的清洗 Done。
