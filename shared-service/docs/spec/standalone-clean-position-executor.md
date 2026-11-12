# 独立清洗定位推进、查询与派发

## 范围与装配

StandaloneCleanPositionExecutor 和 StandaloneCleanPositionQueryExecutor 以 ActionType.Clean 复用既有定位及查询执行核心，串联检查、抬针、版本查询、废液位平移及下针，最终进入 intake_valve。定位运动遵守[预留与结算](<standalone-clean-position-transition.md>)；液路循环、父动作完成及服务受理由后续增量接入。

PositionAction 增加 Clean 成员。专用范围在装配时固定，核对当前任务版本、独立父动作 UUID、动作下标及父节点，只接收首次定位阶段。查询范围排除 inspect。StandaloneCleanError 在执行器准备阶段映射为 invalid_state，其他错误沿用原分类。

## 纯进度推进

prepareStandaloneCleanPositionAdvance 通过 StandaloneCleanPositionContext 重算本次决策，只接受 advance。检查及已到位且停止已确认的定位阶段复用 positionAdvanceDraft，仅替换任务，增加节点下标和任务版本。设备、库存和液路保持原值。

纯推进通过静态定位工厂接入私存重算和重放。候选发布后建立最近定位锚点；同步失败保留旧任务。停止依据不足时保持设备候选，不能通过 advance 跳过运动。

## 新鲜查询

StandaloneCleanPositionQueryContext 继承 PositionQueryContext，使用完整初始清洗上下文及 intakeDependencyVersions(device, [])。lift 和 lower 缺少 Z 版本时选择 STATE Z，waste 缺少平台版本时选择 STATE PLATFORM，采用覆盖这 3 个阶段的静态选择器表。

查询前复核运行任务、独立配置、空针筒、完整依赖、通信同步、运动许可、空闲模式和零未决影响。查询保持阶段、节点、循环、预算、库存和液路，只刷新设备事实及任务依赖。Z 使用派生资源观测，并核对同身份原终态；平台使用原终态。

静态定位工厂为 clean 提供 query 与 advance，现有私存入口重算全部替换值。查询须引用最近定位提交及对应实体快照，意图、登记和观测保持原身份及严格顺序。旧锚点及失配事实遵守原拒绝规则。

## 派发与失败

专用执行器通过原 PositionExecutor 和 PositionQueryExecutor 装配。运动预留刷盘后重查实体、通信代次、普通授权和存储代次，再派发完整单元。成功终态和原事实刷盘后提交结算。纯推进与运动入口共用单实例忙碌和阻塞状态。

未知或不完整结果、登记或观测保存失败、通信失效和结算失败保留原预留并阻塞后续运动。查询失败保持原分类。执行器不重发运动，设备端口由装配层关闭。正式服务能力保持当前已开放范围。

## 实现与验证

专用推进位于 application/tasks/standalone-clean-position-advance.ts，查询上下文位于 standalone-clean-position-query.ts，两个执行器集中于 standalone-clean-position-executor.ts。固定范围在 position-executor-scope.ts 装配，静态定位工厂提供对应入口。

关键验证使用实际 AT1 编解码、独立模拟 Pico Worker 和日志写入器，覆盖以下路径：

- 检查到 intake_valve 的完整定位、独立废液配置、两种版本查询及完整重放。
- 零位移纯推进后的查询锚点和后续运动。
- 错误任务版本及节点、无效阶段拒绝，预留刷盘前零发送。
- 运动 UNKNOWN、同步失败和通信代次变化时保留预留。

回归既有前置清洗派发及定位提交。运行类型检查、构建和 Schema 生成、lint，按测试文件执行。关键验证从第 1 轮计数，最多 3 轮，遵守[项目约定](<../../../AGENTS.md#功能交付与验证>)。
