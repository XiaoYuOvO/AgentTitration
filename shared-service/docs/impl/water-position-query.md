# 定位后的任务所属查询

[查询执行器](<../../src/application/tasks/water-position-query-executor.ts>)连接定位提交后的新鲜查询与两实体依赖刷新，遵守[查询规格](<../spec/water-position-query.md>)。查询支持平台汇总和 Z 明细，正式加水装配见[运行会话](<runtime-water-service.md>)。

## 候选与执行

[加水查询上下文](<../../src/application/tasks/water-position-query.ts>)复用目标定位的父子进度及来源校验。上下文核对当前定位依赖，复制并冻结任务和设备。[共同查询上下文](<../../src/application/tasks/position-query-support.ts>)复用具体资源选择器、事实匹配和草稿装配。各动作负责阶段准入及投影后的依赖计算。

move 缺少平台版本时查询 PLATFORM。其他定位阶段缺少 Z 版本时查询 Z。查询保留定位阶段和节点，任务只刷新依赖及版本、进度序号和更新时间。设备采用既有状态投影，预算、库存及液路保持原值。

[共同查询执行核心](<../../src/application/tasks/position-query-executor.ts>)绑定任务版本及子节点，先建立操作订阅，再通过唯一发送器提交查询。登记刷盘后等待原终态。平台引用原终态，Z 同时保存原终态和派生资源观测，并核对载荷同值。

执行器在提交前核对原实体、授权及通信代次。两实体刷新回执有效后返回成功。结束时解除本次订阅，设备生命周期由装配层负责。

## 原子写入与重放

[公共契约](<../../../contracts/src/task-position-refresh.ts>)定义 task_position_refreshed 的闭合草稿及记录。变更固定为任务、设备两个替换值，事实输入固定为一个事件。新事件使用独立静态校验器，旧 UV 及设备状态格式保持原样。

[私存匹配](<../../src/infrastructure/persistence/business-position-query-matching.ts>)查找任务的[最近定位提交](<water-position-advance.md#私存重算与最近定位提交>)。操作和提交身份须匹配，当前任务与设备须等于索引快照。查询意图须晚于该提交，并关联原提交及固定快照。

意图、登记和查询观测须按日志顺序保存。写入器另查找同身份的原终态，并核对当前观测与原终态同值。Z 原终态必须晚于登记、早于资源观测。

匹配器复用设备状态事实校验，再从私存任务、设备及观测重算完整替换。[业务状态](<../../src/infrastructure/persistence/business-commit-state.ts>)在同步成功后同时发布两实体。[重放器](<../../src/infrastructure/persistence/simulation-journal-replay.ts>)沿用同一匹配路径。

## 故障与诊断

status 保存活动状态及原阻塞代码。通信或存储代次变化时，执行器阻塞后续查询。查询失败或刷新同步失败时，两实体保留此前发布值。

登记写入失败后，执行器继续等待原终态并尝试保存观测。不能持久化的事实由现有策略缓冲。日志中的任务、动作、查询单元及操作 UUID 用于关联最近定位提交与新鲜查询。

## 验证入口

[查询测试](<../../tests/application/water-position-query.test.ts>)覆盖原子发布、错误原提交和替换篡改。旧查询事实早于原定位结算时，重放拒绝刷新。Z 原终态缺失或载荷不匹配时，写入器及重放均拒绝，并保留原实体。

[端口夹具](<../../tests/fixtures/water-position-runtime.ts>)使用真实 AT1 编解码及模拟 Pico。进程内模拟使用受控时钟，独立 Worker 使用真实时间。连续流程依次执行抬针、平台查询、平移、Z 查询及下针，最终日志完整重放。

共同上下文的查询 10 项和[零位移联调](<water-position-advance.md#验证入口>)15 项回归通过，共 2 个文件、25 项测试。两项 Z 原终态回归同时核对写入器和重放保留旧两实体。类型检查、构建和 lint 通过。

[完整加水驱动](<water-driver.md>)已串联定位、阀和取排液，正式受理见[单加水运行会话](<runtime-water-service.md>)。
