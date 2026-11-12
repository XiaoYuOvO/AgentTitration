# 独立清洗定位推进、查询与派发

[独立清洗定位执行器](<../../src/application/tasks/standalone-clean-position-executor.ts>)按[执行器规格](<../spec/standalone-clean-position-executor.md>)装配原定位和查询核心，将检查、抬针、平台查询、废液位平移、Z 查询及下针衔接到 intake_valve。

## 装配与提交

[纯推进入口](<../../src/application/tasks/standalone-clean-position-advance.ts>)复核专用上下文，只接受 advance，并复用原单任务草稿。检查和停止已确认的零位移发布后建立最近定位锚点。

[查询上下文](<../../src/application/tasks/standalone-clean-position-query.ts>)按 lift、waste、lower 使用固定选择器表，分别选择 Z、PLATFORM、Z。上下文重核空针筒、完整依赖和设备就绪，投影后刷新独立父进度的全部初始定位依赖。

[执行器范围](<../../src/application/tasks/position-executor-scope.ts>)绑定 ActionType.Clean、任务版本及独立父节点，查询范围排除检查阶段。专用错误按原执行契约映射。[静态工厂](<../../src/application/tasks/position-reservation.ts>)向私存和执行器提供独立预留、纯推进及查询入口。

运动、纯推进和查询均沿用原刷盘回执、通信及存储代次检查。预留刷盘成功后才派发单元，原事实保存后才结算。UNKNOWN 或保存失败保留原预留，实例阻塞后拒绝重发。预算、库存和液路保持原值。

## 验证入口

[独立清洗派发测试](<../../tests/application/standalone-clean-position-executor.test.ts>)通过[运行夹具](<../../tests/fixtures/standalone-clean-position-runtime.ts>)连接实际 AT1 编解码与独立模拟 Pico Worker。完整路径分别覆盖非零抬针和零位移纯推进，核对自身废液位、查询锚点、最终完整依赖和日志重放。

其他关键用例覆盖首次抬针前查询 Z、旧任务版本、错误节点、前置入口隔离、无效阶段拒绝、预留刷盘前零发送、共享忙碌状态、两阶段同步失败、UNKNOWN 和通信代次变化。首次 Z 查询直接使用检查提交锚点，保持 Lift 阶段和节点下标，实际抬针使用查询后版本。

第 2 轮关键验证通过：独立清洗派发 9 项，原前置派发 8 项及定位提交 38 项回归已通过，共 55 项。第 2 轮仅补强测试，生产代码沿用第 1 轮通过的构建与回归。类型检查、构建及 129 份 Schema 生成通过。lint 为 0 条错误、130 条复杂度警告，比本增量基线增加 1 条。独立静态审查未发现确定实现缺陷，提出的首次 Z 查询覆盖缺口已补齐。

[首次取液阀](<standalone-clean-intake-valve.md>)已承接定位后切阀并进入 Aspirate。[独立取液泵](<standalone-clean-intake-pump.md>)已承接并保存 Settle 原期限。[原期限等待](<standalone-clean-wait.md>)已接通。[连续驱动](<standalone-clean-driver.md>)已串联全部液路与末次抬针，[正式运行时](<runtime-clean-service.md>)通过应用服务完成父收尾。
