# 定位两实体提交与重放

## 范围与契约

定位提交把[加水定位候选](<water-position-transition.md>)、[前置清洗定位候选](<clean-position-transition.md>)及[添加来源定位](<add-source-position.md>)接入模拟日志写入器。提交只更新任务和设备。各动作执行器复用原派发及结算。服务准入由[服务装配](<service-water.md>)决定。

SimulationPositionEffectDraftSchema 与记录 Schema 使用 effect_committed。payload.operation 使用原生枚举 SimulationEffectOperation.Position，值为 position。phase 使用既有 reserve 或 settle，action_result 固定为 null。payload.now_ms 保存候选使用的时间，范围复用恢复输入的时间边界。

changes 为任务、设备两个已存在实体的固定元组。correlation 要求任务、动作、单元和操作 UUID。settlement_keys 只有原操作的单成员阶段键。reserve 的 input_event_ids 为空；settle 恰好引用一个已刷盘终态。旧 advance 三实体草稿与记录保持原格式。

## 候选接口

定位构造器消费任务、设备、时间及单元与操作身份；可选 parent_node_id 供[Accepted 振荡首次启动](<shake-start.md>)建立父进度，执行器从请求提供，私存重建从原预留单元读取。共享 ActionContext 可以继续传入，暂停身份不参与定位预留。定位资源由装配时具体选择器提供：MXY 对应 X/Y，MZ 对应 Z，RackMove 对应 RACK。

应用层提供定位草稿装配函数，组合两实体候选、提交 UUID、关联身份和时间。装配不证明持久化。写入器、日志校验器和重放共同接收定位闭合分支，独立生成对应公共 Schema。

运行校验按 operation 使用静态完整表分派。UV、定位、零位移及[阀提交](<valve-effect-commit.md>)由具体分支类分别编译及预热，避免大联合函数的栈溢出。草稿与记录复用该分派规则。公共合并 Schema 继续表达完整联合契约。

## 预留核对

预留从私存任务与设备调用createPositionReservation，按当前固定动作使用完整静态处理器表：

- Water调用WaterPositionReservation。
- Clean调用[独立清洗定位预留](<standalone-clean-position-transition.md>)，核对独立父进度与自身策略。
- Add按完整父阶段表分派。PreClean调用CleanPositionReservation，Source调用AddSourcePositionReservation；Aspirate、Target和Dispense分别使用[取液后抬针](<add-intake-lift.md>)、[目标定位](<add-target-position.md>)和[排液后抬针](<add-dispense-lift.md>)。PostClean按清洗阶段选择[初始定位](<post-clean-position.md>)或[末次抬针](<post-clean-lift-after.md>)。
- Dropwise按完整父阶段表分派。Source、Aspirate、Target和Dispense分别使用[来源定位](<dropwise-source-position.md>)、[取液后抬针](<dropwise-intake-lift.md>)、[目标定位](<dropwise-target-position.md>)和[排液后抬针](<dropwise-dispense-lift.md>)。
- Shake使用[振荡半程预留](<shake-transition.md>)，固定起点并按成功往返推进循环。
- 其余动作和阶段保持未支持语义。

任何任务已有在途单元时，拒绝新增定位预留。当前动作与草稿关联身份匹配后，重算结果须与草稿的全部替换值、事实输入和结算键相同。

定位预留刷盘后，私存结算索引保存运动前任务和设备。基值来自写入器当前实体，调用方不能提供。该索引与既有结算索引共用身份去重。候选发布前，查询仍返回旧实体。

## 事实与成功结算

结算读取原定位预留及基值，通过同一工厂从运动前任务重建对应动作的预留对象。当前设备须等于原预留替换值。任务须等于原预留替换值。支持边界控制的单元也可匹配登记后已持久化的暂停或取消候选。成功结算应用该管理意图，同时发布位置、下一进度和任务状态。受控范围见[加水](<water-position-transition.md#成功结算候选>)、[振荡](<shake-transition.md>)、[添加](<service-add.md#后台执行与等待>)、[滴加](<service-dropwise.md#后台执行与原期限>)、[清洗](<service-clean.md#后台执行与完成>)和[滴定](<titration-budget-management.md>)。任务、动作、设备、单元及操作关联须一致。

发送意图须包含原预留提交 UUID。命令、成员和资源须与原单元相同。固定快照引用分别采用快照内容哈希、布局哈希与标定哈希。布局和标定使用规范 JSON 的 SHA-256。停止目标为空。

发送意图、登记和观测须属于同一实例、通信代次和 Pico 编号，并关联同一任务、动作、单元和操作。登记及观测中的原实例和原通信代次均须匹配。日志顺序严格为预留、发送意图、登记、观测。定位与阀提交复用单成员事实关联函数，定位候选及阶段重算仍由定位处理器负责。

写入器只从私存事实构造已保存观测，再调用定位成功结算。草稿中的输入、结算键及全部替换值须与重算结果相同。可选通信代次或 Pico 关联字段存在时，也须与事实相同。成功发布仍由一次追加和同步完成。

缺少登记、错误预留、事实身份失配或替换值失配均拒绝。UNKNOWN 和不完整结果继续保留在途预留，不生成成功结算。

## 重放与恢复

重放从每条有效定位预留重建运动前基值，成功结算复用实时核对规则。加水、添加、滴加、独立清洗和滴定的定位结算若进入手动暂停，私存索引保存该暂停任务。恢复前任务与索引快照相同时，恢复提交只更新索引中的任务，保留原设备和定位回执，用于后续位置查询或父动作完成。状态交接复制基值及去重索引。

只有成功事实而没有结算记录时，重放保留预留。正常恢复仍将原任务置为 interrupted，并保留未知影响。恢复后的任务不能用旧定位预留继续推进。历史成功记录只在原日志顺序内重建。

## 验证

关键测试覆盖 MXY/MZ 的预留、事实索引和成功结算。Windows CLI 验证受控定位的暂停恢复、取消及重放。添加和滴加分别验证原定位记录支持下一子阶段、取消后保留已确认量。清洗验证末次抬针暂停后以原回执完成，以及废液位平移取消后保留当前位置。追加和同步前旧值可见，同步失败保留已发布状态。完整重放及状态交接保持实体和去重身份。缺少结算的恢复保持锁定。

篡改运动基值、单元、父进度及事实关联均拒绝。来源库存和整个液路保持原值。清洗另验证子阶段篡改、缺登记、同步前不可见及无结算恢复。回归加水定位和两类纯候选。

验证使用 `npm run typecheck`、`npm run lint`、`npm run generate`。关键测试按文件执行 `node --max-old-space-size=8192 node_modules/vitest/vitest.mjs run <测试文件> --pool=forks --maxWorkers=1`。同一功能最多 3 轮关键验证，方案与代码分别提交。
