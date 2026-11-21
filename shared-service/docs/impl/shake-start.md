# 振荡 Accepted 首次预留原子启动

[initialShakeTask](<../../src/application/tasks/shake-start.ts>)按[原子启动规格](<../spec/action-uv-and-shake.md>)为 Accepted 空进度构造内存中的 Running/Inspect 候选。实际开始状态随首个 RACK reserve 同步发布，之后沿用[完整振荡驱动](<shake-driver.md>)完成固定往返与父完成。

## 候选与执行

[驱动上下文](<../../src/application/tasks/shake-driver-context.ts>)及[半程上下文](<../../src/application/tasks/shake-position-transition.ts>)先复用固定任务定义，再调用同一纯初始化函数。函数核对首个固定 Shake、空进度、空开始与完成时间，以及无暂停、取消意图和在途单元。父节点 UUID 与本次时间在入口验证；任务版本和进度计数保留到原预留更新。

内存候选的起点和依赖均为空。原半程构造从本次可信 RACK 位置取得固定起点，复核运动门禁与两端范围后，将 Running、started_at、Inspect、起点及在途单元装入任务替换值。预留同步成功前没有单独开始记录，查询仍返回 Accepted，发送器尚未派发。

[定位身份范围](<../../src/application/tasks/position-executor-scope.ts>)允许首个 Accepted Shake 的动作及版本身份。执行器通过可选 parent_node_id 提供请求父节点，已有 Running 和其他定位动作保持原路径。驱动初始候选构造错误按原普通入口拒绝处理；首次预留失败沿用 ReserveNotDurable 并阻塞实例。

## 私存重建

[定位匹配](<../../src/infrastructure/persistence/business-position-matching.ts>)从当前私存 Accepted 基值及候选在途单元的 node_id 重算首次预留。同步后保留的预留前基值仍为真实 Accepted；成功结算从原预留单元读取同一节点，用相同构造器恢复预留对象，再核对原事实链。

全部实体替换值继续参与私存比较，开始时间或固定起点篡改在写入及重放均被拒绝。日志格式和公开 Schema 保持原值。

## 验证

第 2 轮通过 3 个文件、46 项：

- [原子启动](<../../tests/application/shake-start.test.ts>)6 项：Accepted 空进度直接完成两次往返、首个预留同时发布开始及在途、同步前零发送、同步失败保留、旧请求拒绝，以及开始时间/起点篡改与合法哈希重放拒绝。
- [完整振荡驱动](<../../tests/application/shake-driver.test.ts>)12 项：原 Running、原期限续跑、父完成及后续动作交接。
- [原定位提交](<../../tests/persistence/position-effect-commit.test.ts>)28 项：MXY/MZ 私存匹配、事实链与重放。

类型检查、构建及 129 份 Schema 生成通过；lint 为 0 条错误、126 条复杂度警告，比基线增加 1 条。独立只读审查未发现当前主流程确定缺陷或关键覆盖缺口。[共享夹具](<../../tests/fixtures/shake-runtime.ts>)可直接保存 Accepted，原 Running 默认准备保持。

## 后续接入

[单振荡服务](<service-shake.md>)已装配显式工厂、纯预检与原期限等待循环，首次启动复用本入口。[正式 RACK 准备与运行会话](<runtime-shake-service.md>)已装配本入口和 CLI/MCP，M1-G2 其余验收继续进行。
