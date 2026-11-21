# 振荡有限运动核心

[nextShakeMotion](<../../src/application/actions/shake-motion.ts>)实现[振荡运动规格](<../spec/action-uv-and-shake.md>)。核心生成往程或回程的有限运动候选，[正式运行会话](<runtime-shake-service.md>)通过完整驱动执行。

## 固定起点与本次前提

输入保存当前设备、Outward/Return 阶段、固定 origin_steps 和可选预期依赖。边界复用契约中的设备实体、步数及依赖 Schema，按完整字段表拒绝额外属性，按静态阶段表确认支持范围。输入复制冻结后交给私有构造的专用上下文。

上下文先检查未决影响，再检查同步、许可、IDLE 及当前 RACK 能力、参考、位置、停止与版本。通过后才构造可信位置和版本上下文。预期依赖与当前设备及 RACK 版本完整比较；不符则返回暂停候选。

往程终点由 origin_steps 加快照半程乘方向取得；回程交换同一对起终点。两个具体阶段类由静态完整表选择。当前位置必须恰为所选阶段起点，两个端点和单段参数均须符合固定范围。速度采用 shake.speed_raw，期限采用 RACK 配置；原生命令 Schema 最终校验 RackMove。

输出与嵌套字段深复制冻结。核心保持输入和原实体，不访问设备端口或持久化端口。

## 验证与接入

[关键用例](<../../tests/application/shake-motion.test.ts>)复用原动作上下文，覆盖正反方向往返、当前版本、固定起点、就绪门禁、依赖变化、行程限制及未决影响锁定。原[定位决策](<../../tests/application/transfer-position.test.ts>)作为共用契约与夹具回归。

第 3 轮通过 2 个文件、30 项测试，其中振荡核心 8 项、原定位 22 项。类型检查、构建及 127 份 Schema 生成通过；lint 为 0 条错误、120 条复杂度警告，比基线未增加。独立只读审查未发现确定核心缺陷或本增量主流程关键覆盖缺口。

[RACK 模拟有限运动](<simulated-rack.md>)、[新鲜状态及管理结果投影](<rack-state-commit.md>)、[振荡持久化往返](<shake-transition.md>)、[循环驱动](<shake-driver.md>)及[父完成提交](<shake-completion.md>)已接通。完整驱动已自动调用父完成，[正式运行会话](<runtime-shake-service.md>)已装配 CLI/MCP。M1-G2 其余验收继续进行。
