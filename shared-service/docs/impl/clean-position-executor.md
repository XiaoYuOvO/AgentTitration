# 清洗定位发送链

[清洗定位执行器](<../../src/application/tasks/clean-position-executor.ts>)及[清洗查询执行器](<../../src/application/tasks/clean-position-query-executor.ts>)已串联前置清洗的定位、纯进度和查询，遵守[发送执行器规格](<../spec/liquid-path-and-cleaning.md>)。初始定位完成后进入 intake_valve，[清洗阀执行器](<clean-valve-executor.md>)继续切阀至 aspirate。双泵成功后，同一定位执行器完成[末次抬针](<clean-lift-after.md>)并进入清洗 done。随后 advance 通过[父添加推进](<clean-parent-advance.md>)交接至 Source。

## 动作范围与共同核心

[PreClean 范围](<../../src/application/tasks/position-executor-scope.ts>)绑定 Add 父动作及 clean 子节点，固定为两个清洗入口的装配依赖。准备错误转换为既有状态代码，清洗门禁由原上下文负责。

[共同定位核心](<../../src/application/tasks/position-executor.ts>)执行预留刷盘、发送前复核、派发和成功结算。execute 与 advance 共用活动及阻塞状态。[共同查询核心](<../../src/application/tasks/position-query-executor.ts>)保存查询事实并提交两实体刷新。

运动和纯进度准备阶段的 CleanPositionError 返回普通 invalid_state 拒绝。查询准备故障沿用原阻塞规则。请求仍绑定具体动作成员，加水的构造器、请求类型及公开方法保持原值。

## 连续流程与故障

调用方先通过 advance 推进检查，再按当前定位决策选择运动或零位移。成功回执对应的操作及提交 UUID 构成下一查询依据。平台及 Z 查询补齐版本后，后续运动使用已刷新依赖。

预留尚未同步时不会发送。通信代次变化、登记写入失败及结算失败均保留原预留。登记失败后仍保存原终态，不能持久化的证据进入原事实缓冲。实例保持阻塞，端口由装配层关闭。

## 验证入口

[清洗执行器测试](<../../tests/application/clean-position-executor.test.ts>)的 8 项在第 3 轮通过，覆盖以下主路径：

- 独立模拟 Pico Worker 经真实 AT1 编解码完成检查、抬针、平台查询、废液位平移、Z 查询及下针。
- 已到安全高度时，零位移推进不派发，查询使用新锚点继续运动。
- 旧版本、父节点代替子节点及非首循环在发送前拒绝。
- 预留同步前不发送，运动及 advance 共用忙碌状态。
- 登记写入失败保留原终态，通信失步及结算失败保留完整预留。

[模拟端口夹具](<../../tests/fixtures/water-position-runtime.ts>)接受显式初始动作上下文，默认加水输入保持原值。测试完整重放任务、设备及库存，并核对预算、循环和液路保持原值。

加水定位 13 项、查询 10 项及零位移 15 项兼容回归通过，共 4 个文件、46 项测试。入口及结果见[加水执行器说明](<water-position-executor.md#验证入口>)。

类型检查、构建及 105 份 Schema 生成通过。lint 为 0 条错误、94 条复杂度警告。
