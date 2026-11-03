# 模拟双泵 PAR

[模拟 Pico](<../../src/infrastructure/simulation/simulated-pico.ts>)使用 ParallelPumpHandler 接入针筒与水泵组合。行为遵守[双泵规格](<../spec/simulated-pump-parallel.md>)，成员顺序由原命令 Schema 保证。

## 受理与执行

pumpRejection 为单泵和双泵共用前置检查。ParallelPumpHandler 先核对组合，再检查两个成员。全部通过后，beginPumps 更新资源版本并建立一个 SimulatedParallelPumpUnit。校验失败时两个资源保持原值。

[执行单元](<../../src/infrastructure/simulation/simulated-pico-unit.ts>)保存同一开始时刻、固定完成时间和最早成员期限。count=2 供 SYSTEM 与 SYNC 报告成员数量，busy 同时覆盖两泵。finishPumps 共用原单泵的带符号累计和未知失效规则。

完成结果包含两个独立成员。成员结果按各自位移保存效果、版本和三项计量值。超时保留请求及已发送量，两泵参考和计数失效。撤销许可后完成的组进入 HOLD。

[能力表](<../../src/infrastructure/simulation/simulated-capabilities.ts>)在第 11 页提供已验证的软件组合。数值边界仍由成员泵能力规定，跨板组合保持未支持。

## 原始事实

[观测契约](<../../../contracts/src/device-observation.ts>)接受固定双泵组终态和终态成员事实。原观测分支顺序保持不变，设备状态提交仍使用原状态与管理结果规则。

[正式端口](<../../src/infrastructure/device/at1-result-observers.ts>)从组终态发出两个成员观测。事实策略保存各自事件，成员下标参与事实摘要。同一组请求的实例、通信代次和请求编号保持一致。

## 验证入口

[双泵字节测试](<../../tests/simulation/simulated-pump-parallel.test.ts>)覆盖 -200000/+100000 步完成、互斥、查询保活、整组拒绝、零步、SYNC 和最早期限。正式解析结果再经 M1 Schema 验证。[单泵字节测试](<../../tests/simulation/simulated-pico.test.ts>)沿用同一夹具，继续核对原协议。

[真实恢复测试](<../../tests/device/device-state-recovery.windows.test.ts>)保存双泵意图、登记、两个成员与组终态。成功与 UNKNOWN 分别核对两个成员及组载荷。每条事实核对原身份和日志顺序。UNKNOWN 后显式查询发布 FAULT，两泵的参考、位置和停止依据转为未知。完整发布链重读后设备实体相同，初始日志保留原字节。原始双泵事实保持液路与库存原值。

关键验证覆盖 6 个文件、78 项测试，全部通过。真实恢复与 UV 的第 2 轮定向验证共 3 项通过。类型检查、构建及 83 份公共 Schema 生成通过。lint 为 0 条错误、52 条复杂度警告。
