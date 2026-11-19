# 滴定补取来源机械链实现

按[补取来源规格](<../spec/titration-refill-source.md>)将Refill/Lift接入原来源定位、新鲜查询、取液阀、针筒取液与取液后抬针。成功后父保持Refill，来源传输进入Done，等待返回目标准备。

## 代码入口

- [补取共用状态](<../../src/application/actions/titration-refill-state.ts>)核对当前累计预算与任务预算一致、零预留、固定项目资源及Refilling请求；[来源状态](<../../src/application/actions/titration-refill-source-state.ts>)校验refill_stage/传输阶段映射。[原来源捕获](<../../src/application/actions/titration-source-context.ts>)分别保留首次零已用规则与补取累计量规则。补取允许同来源同批次完整脉冲余液，余液加新增取液量须在容量内。
- [来源定位](<../../src/application/actions/titration-source-position.ts>)成功候选同步更新refill_stage。[取液阀转换](<../../src/application/tasks/titration-intake-valve-transition.ts>)在补取时保持Refill，子阶段进入Pump、refill_stage进入Aspirate。
- [取液泵转换](<../../src/application/tasks/titration-intake-pump-transition.ts>)复用原三实体精确计量；新增量单独占用、扣除并释放库存，针筒内容保留原余液。成功进入LiftAfter。[安全抬针](<../../src/application/actions/titration-intake-lift.ts>)允许减去新增量后仍有完整脉冲余液，来源、批次、非负差额及总容量继续检查。
- [定位工厂](<../../src/application/tasks/position-reservation.ts>)按完整RefillStage表选择原来源定位或原安全抬针；[阀工厂](<../../src/application/tasks/valve-reservation.ts>)及[取液泵工厂](<../../src/application/tasks/intake-pump-reservation.ts>)接入Refill，由具体受控上下文校验子阶段。[定位scope](<../../src/application/tasks/position-executor-scope.ts>)、[阀scope](<../../src/application/tasks/valve-executor-scope.ts>)及[泵scope](<../../src/application/tasks/intake-pump-executor-scope.ts>)继续核对当前版本、动作、传输节点和视觉会话。
- [定位锚点](<../../src/infrastructure/persistence/business-position-anchor.ts>)纳入PrepareRefill，沿原回执供新鲜查询使用。私存与重放继续通过原工厂重算全部实体替换，沿原日志格式。

## 验证入口

[补取来源测试](<../../tests/application/titration-refill-source.test.ts>)只创建一个真实Worker，从真实100nL有限段和后续窗口登记450nL不足余液请求。逐阶段核对父Refill、Refilling、累计4步已用、零预留、固定会话、项目资源、原请求历史及库存；新鲜查询核对阶段锚点与原发送意图。

真实取液预留同步时检查三实体尚未发布且零发送，成功后核对199904步、新增4997600nL、针筒内容9996001/2nL及库存仅扣新增量，再抬至Z=0并完整重放。纯上下文使用真实阶段实体副本，覆盖错误补取阶段、请求相位、父/任务用量不一致、预算超限及非零预留。

恢复测试使用同次真实取液已刷盘预留前缀及原成功结算草稿，正式恢复后保存累计预算、补取历史、未知内容候选与4997600nL库存占用，拒绝旧成功结算并完整重放。UNKNOWN终态及结算同步失败沿用[原取液Worker测试](<../../tests/application/titration-intake-pump-executor.test.ts>)：本轮未改变公共执行器、完整事实校验或故障阻塞规则。

新增3项测试第三轮全部通过；原来源定位8项、取液阀8项、取液泵9项、取液后抬针8项和补取登记10项第二轮通过，合计46项。类型检查、构建及186份契约生成通过；lint为0错误、196条警告，新状态校验复杂度11，新增复杂度均低于20。独立只读审查未发现确定Required/Critical或实际关键漏项。

首轮只在类型检查阶段发现测试options.store的静态类型缺readInventory，改为显式传入真实writer；第二轮真实全链及恢复通过，唯一失败为纯测试误要求名义体积约分。改为整数交叉相乘核对精确值后，第三轮新增3项全部通过，生产代码保持第二轮版本。

[返回目标与机械就绪](<titration-refill-target.md>)承接来源Done；新窗口、最终判断和正式滴定驱动继续接入，M1-G2目标保持进行中。
