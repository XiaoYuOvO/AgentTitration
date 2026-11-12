# 振荡正式单元派发

[ShakePositionExecutor](<../../src/application/tasks/shake-position-executor.ts>)通过固定的振荡身份范围复用[PositionExecutor](<../../src/application/tasks/position-executor.ts>)，遵守[振荡执行器规格](<../spec/shake-position-executor.md>)。往程、回程和停留推进沿用[持久化往返](<shake-transition.md>)的固定起点及私存结算。

## 身份与发送

[身份范围](<../../src/application/tasks/position-executor-scope.ts>)绑定未完成 Shake 进度、任务版本、父动作及父节点；[首次预留启动](<shake-start.md>)另允许 Accepted 首个 Shake 的空进度，以请求父节点构造原子开始候选。PositionAction 子集加入 Shake；[排液驱动接口](<../../src/application/tasks/dispense-driver-scope.ts>)单独采用 DispenseAction，保持 Water/Add 的定位、阀及泵装配范围。

执行器先同步完整预留，再检查授权、通信代次及两实体替换值，之后提交 RACK 单元。唯一发送器保存意图，执行器保存登记和原终态，核对同操作/代次/编号与 ticket 结果。只有已持久化完整 OK 才提交成功结算，UNKNOWN 保留预留并阻塞实例。

advance 复用原纯进度入口。未到期时返回普通拒绝，实例仍可执行到期请求；到期后只发布 Return 进度，设备和发送计数保持原值。执行器状态、忙碌门禁、异常阻塞及订阅释放沿用共同核心。

## 验证

第 2 轮通过 3 个文件、23 项：[正式发送链](<../../tests/application/shake-position-executor.test.ts>)4 项、[振荡持久化](<../../tests/persistence/shake-position.test.ts>)6 项、[加水执行器](<../../tests/application/water-position-executor.test.ts>)13 项。类型检查、构建及 127 份 Schema 生成通过；lint 为 0 条错误、121 条复杂度警告，未增加。独立只读审查未发现当前主流程确定缺陷或关键覆盖缺口。

新发送测试使用正式设备端口及模拟 Pico Worker。显式 SYNC、REF、SYSTEM 和 ARM 后，夹具固定同代次及可信位置；参考位置为 200，累计板计数为 0。连续两次往返验证 RACK 版本、固定起点、实际正反位移、到期前拒绝和到期后纯任务推进，并完整重放内存日志。原始 UNKNOWN、预留同步失败、旧版本/节点和同步前发送门禁均通过。

[共享振荡夹具](<../../tests/fixtures/shake-position.ts>)供新发送测试及原持久化用例复用。原持久化关键断言保持，固定快照内容重新计算规范哈希。

## 后续接入

正式 RACK 半程发送与停留 advance 已接通，[循环驱动](<shake-driver.md>)已串联固定次数往返及原期限续跑。[父完成提交](<shake-completion.md>)发布动作结果并推进任务。完整驱动已自动调用父完成，[正式运行会话](<runtime-shake-service.md>)已接通 RACK 准备及 CLI/MCP。M1-G2 其余验收继续进行。
