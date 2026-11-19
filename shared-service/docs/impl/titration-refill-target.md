# 滴定补取返回目标实现

按[返回目标规格](<../spec/titration-refill-target.md>)复用原目标准备、目标定位/新鲜查询和排液阀，将补取来源Done推进到固定目标Refill/Done、refill_request.Ready。累计目标预算、同来源内容及库存保持，剂量窗口仍关闭。

## 代码入口

- [补取共用固定状态](<../../src/application/actions/titration-refill-state.ts>)由原来源校验提取，负责固定初值、项目资源、累计预算一致、零预留及Refilling相位。[来源状态](<../../src/application/actions/titration-refill-source-state.ts>)继续校验原来源映射，[目标状态](<../../src/application/actions/titration-refill-target-state.ts>)负责目标映射与scope。
- [目标准备上下文](<../../src/application/tasks/titration-target-context.ts>)增加Refill入口，复用完整取液、安全抬针与Z=0检查。[目标准备](<../../src/application/tasks/titration-target-preparation.ts>)保持Refill与原请求身份，构造零选量的新目标传输节点。原PrepareTarget提交、私存重算、查询锚点和重放沿原契约。
- [目标机械上下文](<../../src/application/actions/titration-target-context.ts>)区分首次零已用与补取累计量，校验唯一来源捕获、可信同来源同批次内容、容量及原实时设备前提。[定位决策](<../../src/application/actions/titration-target-position.ts>)同步推进RefillStage，原查询刷新依赖。
- [排液阀转换](<../../src/application/tasks/titration-dispense-valve-transition.ts>)在完整成功后保持父Refill、进入Done，将原请求相位置Ready；首次路径仍进入Vision。当前预留保持Refilling及两级在途，Ready只在结算同步成功后发布。
- [定位工厂](<../../src/application/tasks/position-reservation.ts>)与[阀工厂](<../../src/application/tasks/valve-reservation.ts>)通过完整RefillStage表装配原具体处理器。[定位scope](<../../src/application/tasks/position-executor-scope.ts>)及[阀scope](<../../src/application/tasks/valve-executor-scope.ts>)继续校验当前版本、动作、传输节点和视觉会话。

## 验证

[返回目标测试](<../../tests/application/titration-refill-target.test.ts>)使用[真实补取夹具](<../../tests/fixtures/titration-refill-target.ts>)，只创建一个Worker。完整链从真实100nL有限段、450nL不足余液请求和199904步新增取液开始，继续返回目标及切回排液阀。逐阶段核对used4/reserved0、固定会话/项目资源、库存、9996001/2nL内容和旧请求历史；目标准备sync前保持旧视图与零发送，新鲜查询引用原阶段锚点。

准备、首个实际定位预留和最终阀结算各篡改预算/请求相位，共6个合法Schema/hash候选，在私存与重放中均应拒绝。真实阶段副本覆盖提前准备、错误阶段/相位/目标、预算错配/超限和预留。最终Refill/Done/Ready保持空窗口并拒绝旧请求受理为段。

恢复使用同次真实排液阀已刷盘预留前缀，验证Refilling、累计预算、历史、库存和未知内容候选保持，拒绝原未发布成功结算与携新提交身份的旧准备。原链按epoch1比较回执，恢复及新重放链按epoch2比较，封存的恢复源仅供交接。UNKNOWN和同步失败沿用[原排液阀测试](<../../tests/application/titration-dispense-valve-executor.test.ts>)，公共派发、事实及故障路径保持。

新增 3 项及既有 42 项定向回归全部通过，覆盖首次目标准备、提交、定位、排液阀和补取来源。类型检查、构建和 186 份契约生成通过。补充验证捕获目标平移登记前的 `PROTOCOL_ERROR`，两次传输相隔约 3.2 秒。测试改用 `Buffer.equals` 比较日志字节后，真实运动、重放和恢复全部通过。补充验证共两轮，修正限于测试。

`Ready` 表示机械就绪。原不足余液请求的处理记录仍为 `segment_accepted=false`。补取后新窗口负责发布新的剂量纪元。
