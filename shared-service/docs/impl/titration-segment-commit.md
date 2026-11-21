# 滴定有限段持久化与实际派发实现

按[提交与派发规格](<../spec/state-projection-commits.md>)把原[有限段候选](<titration-segment.md>)接入预留刷盘、真实模拟Pico、登记与终态保存、完整成功两实体结算。重复请求返回原记录，段完成后保持窗口关闭。

## 契约与私存

[规范写入与历史](<../../../contracts/src/titration-segment.ts>)保持严格请求及单Reserve/Settle关联。[模拟提交](<../../../contracts/src/simulation-commit.ts>)以titration_segment独立操作保存请求、原绑定、窗口和阶段；[规范草稿装配](<../../src/application/tasks/titration-segment-effect-draft.ts>)固定全部请求/单元/原生关联。原通用pump继续对Titrate保持未支持。

[独立段索引](<../../src/infrastructure/persistence/titration-segment-ledger.ts>)保存原两实体和窗口，Reserve从实际最新窗口/实体重算，Settle从原基值重建单元。原事实先按视觉请求、会话及逻辑运行过滤，再由[原事实关联](<../../src/infrastructure/persistence/reserved-effect-facts.ts>)核对预留、意图、登记、终态及快照/命令/资源，重建完整替换值。索引在sync后随实体发布，fork深复制，读取返回独立历史副本。

[静态操作校验](<../../src/infrastructure/persistence/effect-operation-validation.ts>)装配独立具体类，[codec](<../../src/infrastructure/persistence/simulation-journal-codec.ts>)核对请求与外壳服务实例，[完整重放](<../../src/infrastructure/persistence/simulation-journal-replay.ts>)沿用同一私存重算。

## 真实绑定、发送与结算

[会话](<../../src/application/tasks/titration-vision-session.ts>)的connectedBinding从真实私有状态确认已加载且仍独占原连接，允许正常任务/设备推进；机械和预算仍由本次受控候选复核。[专用writer](<../../src/infrastructure/persistence/journal-writer.ts>)读取原型方法并在队列内复核。相同请求在入队前和队列内均按原真实绑定返回原回执，重新分配内部身份不重复预留。

Reserve成功返回前，writer保存该操作的内存连接guard；[设备日志policy](<../../src/infrastructure/device/journal-device-policy.ts>)的发送授权同时核对原故障/存储代次和活动guard。原AT1发送器在意图刷盘后、实际写入前再次检查，断开不会继续发送新的运动。Settle发布后清除guard，恢复不复制旧进程guard。

[执行器](<../../src/application/tasks/titration-segment-executor.ts>)通过[结构化Store接口](<../../src/application/tasks/titration-segment-execution.ts>)调用专用Reserve，回执、当前两实体、绑定及代次复核后submit原单元。历史请求先走原绑定鉴权，已结算返回原Succeeded，未结算返回Pending，均不派发。

登记、终态回执及Settle按Store.status存储健康和同代次判断；运动完整结束后断连仍提交实际确认量。发送授权单独决定是否允许新运动。存储故障、UNKNOWN及事实不符保留占用并阻塞本实例，恢复后旧候选不能继续结算或自动重发。

## 验证

[真实Worker夹具](<../../tests/fixtures/titration-segment-runtime.ts>)贯穿原两条机械入口、真实模拟视觉及窗口，再执行有限泵。[持久化与派发测试](<../../tests/persistence/titration-segment.test.ts>)覆盖精确量、原事实顺序、历史/并发去重、队列或意图同步期间断连、完整完成后断连计量、两阶段sync故障、合法结构/hash篡改及正式恢复。

第二轮4个文件共35项通过：新持久化与真实派发14项、原有限段候选9项、原窗口持久化10项、原真实设备日志2项。两条真实Worker链、并发同请求原回执、队列/意图同步断连零发送、完成后断连仍计量、两阶段同步故障、合法结构/hash篡改及正式恢复均通过。类型检查、构建及179份契约生成通过；lint为0错误、189条警告，新增run复杂度18、dispatch复杂度17、reserveTitrationSegment复杂度20，均未超过硬上限20。

独立审查发现1项Required：首次sync期间同请求重新分配内部身份会错误拒绝。队列内历史复核已修正，并由新增回归验证。首轮run复杂度26超过硬上限，合并重复历史回执处理后第二轮通过；计量回执按存储健康判断的实际断连路径已补测。

[后续窗口](<next-vision-window.md>)接通同一加载连接上的连续有限段；后续驱动继续串联补取与最终判断。正式服务仍为[8类装配](<service-start.md>)，M1-G2尚未完成。
