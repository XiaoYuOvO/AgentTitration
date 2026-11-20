# 阀两实体提交与重放

## 范围与契约

本功能将[加水取排液阀候选](<water-valve-transition.md>)和[清洗取液阀候选](<clean-intake-valve.md>)接入模拟业务写入器。候选共用 valve 操作，预留和成功结算只替换任务、设备两实体。[加水阀执行器](<water-valve-executor.md>)负责预留、派发和事实结算。服务准入见[单加水受理](<service-water.md>)。

effect_committed 增加 SimulationEffectOperation.Valve，值为 valve。草稿和记录使用独立闭合 Schema。payload 保存 operation、reserve 或 settle 阶段、固定 null 的 action_result，以及 now_ms。时间沿用恢复输入边界。

changes 固定为任务、设备两个已有实体。correlation 要求任务、动作、单元及操作 UUID。settlement_keys 为本操作的单成员阶段键。reserve 无事实输入，settle 恰好引用一个已刷盘原终态。旧 UV、定位和零位移格式保持原值。

草稿装配函数只组合已有候选、提交 UUID、关联和时间。运行校验按操作使用静态完整表及具体校验类，分别编译和预热。公共合并 Schema 包含阀分支，并单独生成阀草稿及记录 Schema。

## 预留与基值

写入器在出队时从当前私存任务、设备调用 createValveReservation。工厂使用完整动作表，water 构造 WaterValveReservation。add 再按完整父阶段表分派：PreClean 构造 CleanValveReservation，Source 构造[添加取液阀](<add-intake-valve.md>)的 AddIntakeValveReservation，Target 构造[添加排液阀](<add-dispense-valve.md>)的 AddDispenseValveReservation，PostClean 通过[后置取液阀入口](<post-clean-intake-valve.md>)或[排液阀入口](<post-clean-dispense-valve.md>)构造 CleanValveReservation。clean 通过[独立清洗首次取液阀](<standalone-clean-intake-valve.md>)构造独立预留对象。其余动作和阶段返回未支持。关联身份须匹配当前任务与动作，任何任务已有在途单元时拒绝新预留。重算结果须与全部替换值、事实输入及结算键相同。清洗阶段及验证见[清洗阀提交](<clean-valve-commit.md>)。

同步成功后，结算索引保存本次预留及阀切换前的任务、设备。原液路基值来自写入器私存，调用方不能提供。该索引沿用单成员阶段身份去重；任务和设备与索引一起发布。

阀预留不更新最近定位提交索引。已改变的实体使原定位快照失效。

## 事实关联与成功结算

写入器读取原阀预留及基值，再构造对应动作的阀预留对象。任务、动作、设备、单元及操作身份须一致，当前设备须等于原预留替换值。当前任务须等于原预留替换值。支持边界控制的候选还可接受登记后已持久化的管理意图。边界规则见[加水阀](<water-valve-transition.md#成功结算候选>)、[添加任务控制](<service-add.md#后台执行与等待>)、[滴加任务控制](<service-dropwise.md#后台执行与原期限>)和[滴定任务控制](<titration-budget-management.md>)。

意图须包含原预留提交 UUID，命令、成员影响及 VALVE 资源须与原单元相同。停止目标为空，固定快照引用核对内容、布局和标定的规范哈希。

意图、登记和观测须关联同一任务、动作、单元、操作、服务实例、通信代次和 Pico 编号。日志顺序严格为预留、意图、登记、观测。草稿携带可选原生关联时，也须与原事实相同。

定位、阀和[排液泵](<pump-effect-commit.md>)共用单成员事实关联函数。共享函数只核对只读事实及因果顺序，具体候选重算和成功规则由各自阶段处理器负责。

阀成功仍只接受匹配命令的 OK、F、OUTPUT 原终态。输出、版本及稳定时长由既有阀候选核对。私存只使用原观测，不接受调用方替代事实。重算结果须与草稿的全部替换值及输入相同。

缺少登记、旧事实、错误身份、篡改替换或 UNKNOWN 均拒绝结算。已保存事实保留，任务及设备继续保留原预留。同步失败也保持此前发布状态。

## 重放与恢复

重放按日志顺序重建阀基值及去重索引，成功结算复用写入器匹配规则。状态交接深复制阀基值、预留和回执，原查询副本保持独立。

只有终态而没有成功结算时，重放保持原预留。正式恢复将原任务置为 interrupted，保留在途及未决影响。恢复后的实体不能用旧阀预留继续推进。

## 代码与验证

应用任务层提供阀草稿装配。持久化层保存阀阶段具体处理器、单成员事实校验及私存基值。运行校验与记录校验沿用同一操作分派，重放复用业务状态准备与发布。

关键验证覆盖完整阀事实链、两实体原子发布、同内容重试、完整重放及状态交接。原液路输出、针筒内容及来源依据须由基值正确恢复；库存和预算保持原值。

篡改预留或结算、缺少登记、事实顺序或快照失配均拒绝。同步失败保持旧值；正式恢复保持锁定并拒绝旧结算。回归定位事实重构、阀纯候选和真实文件单 UV。

验证使用 `npm run typecheck`、`npm run lint`、`npm run generate`。关键测试按文件执行 `node --max-old-space-size=8192 node_modules/vitest/vitest.mjs run <测试文件> --pool=forks --maxWorkers=1`。同一功能最多 3 轮关键验证；方案、事实重构及阀功能分别提交。
