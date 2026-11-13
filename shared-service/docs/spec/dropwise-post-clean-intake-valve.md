# 滴加后置清洗首次取液阀

## 范围与当前捕获

[后置废液位定位](<dropwise-post-clean-position.md>)停在PostClean/IntakeValve后，本入口按固定后置阀参数切换取液输出，成功进入清洗Aspirate。首循环后置吸液、等待、双泵及后续循环继续接入；完整父驱动仍保持零清洗准入，正式服务仍6类动作。

DropwisePostCleanContext复用[已送量捕获](<dropwise-post-clean-position.md#已送量捕获>)，保存固定定义、冻结任务及设备，统一核对当前Post清洗首循环、固定动作正次数、固定post_clean废液位、父子在途和deadline为空、子节点区别于父节点，以及直接复用的空药品来源捕获或真实补取的唯一同来源同批版本。原定位上下文从此捕获继续限定首段四阶段，行为保持。

DropwisePostCleanIntakeValveContext要求IntakeValve，针筒内容已知且精确为空，完整当前依赖匹配原来源捕获。设备同步、空闲、许可及阀能力有效，无未决影响，阀版本已知。XYZ参考有效、位置已知且确认停止，并位于固定后置废液位及下针深度。命令使用actions.post_clean.intake_us和valve_settle_ms，保留药品来源依赖，不读取库存、不重新计量。

## 单元及提交

DropwisePostCleanIntakeValveReservation复用原阀单元、设备预留与完整成功投影。预留保持PostClean/IntakeValve，设置父及清洗子pending和inflight_unit；阀输出和液路降级，空针筒、最终份、两层已送量、预算、库存及原药品来源保持。

原命令匹配的OK、F、OUTPUT终态、递增阀版本、输出及稳定时长全部有效后才能结算。成功恢复原阀前基值的可信液路、清除在途、刷新完整依赖，清洗阶段变为Aspirate；父阶段、最终份及计量保持原值。未知结果及未刷盘结算保留原预留。

原阀工厂在DropwiseStage.PostClean装配完整CleanStage静态表，首次IntakeValve使用具体类，其余保持未支持。DropwisePostCleanIntakeValveExecutor浅继承ValveExecutor，独立作用域绑定任务版本、动作身份及清洗节点；旧来源、目标及添加后置入口拒绝本进度。

预留刷盘后，沿原发送边界复核当前实体、存储代次和通信代次再发送VALVE。私存和重放调用同一工厂，从当前实体、原valve_before、原成功事实重算候选，无新事件、Schema或业务提交模式。恢复后的旧成功结算拒绝。

## 关键验证

纯候选使用区别于前置和普通转液的后置输出、稳定时长，覆盖药品来源0/1捕获、两级预留及完整成功、最终份预算保持、错误阶段/次数/计量和非空/未知/旧依赖/位置拒绝，以及错误输出、旧阀版本、稳定不足和UNKNOWN不放行。

运行夹具复用Accepted真实10份及后置废液位定位，再执行VALVE。核对Aspirate、实际输出、空针筒、最终份预算、库存及全日志重放。主要故障覆盖旧身份/版本/旧入口拒绝，预留刷盘前零发送、两阶段同步失败、UNKNOWN、篡改预算/份量/下一清洗阶段的私存及合法哈希重放拒绝、恢复后旧结算拒绝。大日志精确比较使用Buffer.equals，保留真实Worker和原保活规则。

回归原滴加后置定位、零清洗完成、添加后置取液阀及滴加来源阀。方案与代码分别提交；运行npm run typecheck、npm run generate、npm run lint，关键Vitest逐文件forks、单Worker和8GiB堆上限，最多3轮。保留用户文件和旧运行数据，M1-G2全验收后暂停人工审查。
