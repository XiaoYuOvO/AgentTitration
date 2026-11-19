# 模拟无活动 HALT 与停止依据

## 范围

模拟设备接入 HALT 0,state_version 及正式结果。observe 保留 UV 停止投影，[三泵停止确认](<pump-stop-commit.md>)通过显式操作扩大提交范围。模拟停止完成后可显式 RECOVER 返回 UNARMED。行为遵守[HALT 契约](<../../../docs/spec/at1-control.md#halt-设备停止与控制竞争>)。

[独立模拟 UV 服务](<runtime-uv-service.md>)使用无活动 HALT 建立准备依据。主机结果解码同时覆盖指定 PMOVE 目标的 HALT。CAPS 的 can_halt 保持 false，直到模拟执行与停止处置均可用。

## 模拟停止事务

Pico 登记请求并发送 A，再校验停止目标。已有停止事务时返回 BUSY。无活动 HALT 要求普通槽为空且版本匹配，分别以 TARGET_MISMATCH 和 STALE_STATE 报告失配。指定目标时先核对当前活动编号，失配返回 TARGET_MISMATCH。匹配的 PMOVE 可停止，其他活动类型返回 UNSUPPORTED。版本耗尽时拒绝。拒绝保留原运动许可、执行和模式。

校验成功后，同一调度步骤撤销运动许可并进入 HALTING。停止事务保存控制请求、可选的 PMOVE 原目标和两板确认期限。模拟 B1 在 5 ms 后确认，B2 在 10 ms 后确认。期间继续处理查询、CAPS 和 PING。普通运动、REF、ENABLE、ARM 和 RECOVER 返回 BUSY。停止事务接管原目标的终态推进。

两板确认后，HALT 以 OK、F、BOARD 返回，带当前状态版本和两板 CONFIRMED。终态按目标分为两种。

- 无活动目标保持原 last_terminal_id。无未解决故障时进入 HOLD，已有故障保持 FAULT。空目标在线路上编码为 `0`、`NONE,NONE,NONE` 和 `-`。
- 指定 PMOVE 先固定原单元的 UNKNOWN 终态，清空其位置、参考与板计数依据，更新 last_terminal_id，再返回带原终态的 HALT 结果。模拟故障停止缺少可核实的中途执行计数，设备进入 FAULT。

最近停止请求单独保留。PING、STATE 和 SYNC 保持原结果。重复相同编号返回原登记与结果。`RESULT` 按自身编号登记，返回仍保留的 HALT 或 PMOVE 终态，沿用 [AT1 线协议](<../../../docs/spec/pico-protocol.md#结果字段>)的查询包装。原终态数据不改写。目标已经过期时返回 RESULT_EXPIRED，活动快照及其他目标类型保持未支持。查询不改变运动许可和设备状态。主机解码器分别核对查询结果和原终态，并检查回显目标编号与命令一致。查询结果作为独立的设备观测保存，关联查询编号和通信代次。原终态保留在查询载荷中，停止状态投影继续使用直接取得的停止终态。

RECOVER 仍先检查空槽和版本。只有停止已确认、mode=HOLD 且无未解决故障时，匹配 state_version 与 profile_version=1 的 RECOVER 才返回 UNARMED。运动许可继续关闭。故障及未知执行量保持原有处置要求。

## 结果与事实

HALT 结果保留状态版本、模式和两板停止状态。成功结果要求 F、BOARD、两板 CONFIRMED 及 HOLD 或 FAULT 模式。FAILED 和 UNKNOWN 保留原始停止状态及结果依据。

无活动目标结果要求空目标字段。指定 PMOVE 的结果要求正目标编号、TERMINAL 阶段和原单元的终态码。解码器使用 PMOVE 的结果格式解析附带的原单元证据。其他普通目标的结果保持未支持。验收核对 HALT 成功与原单元执行量未知可同时成立、缺失原单元证据时拒绝结果，以及无活动目标的既有解码。

`M1DeviceObservationSchema` 接受无活动 HALT、指定 PMOVE 的模拟停止确认和 RECOVER 终态。指定 PMOVE 的模拟停止确认要求两板 CONFIRMED、FAULT 模式和原单元 UNKNOWN 终态，保留原请求步数、发送步数和未知执行量。原因码沿用 AT1 的扩展边界。设备状态投影只使用成功且两板确认的无活动 HALT。RECOVER 作为原始事实保存，当前模式和运动许可由新鲜 SYSTEM 查询更新。

## UV 停止投影

终态投影按 NativeOperation 使用静态完整处理器表，CAPS 与 HALT 的具体载荷保持关联。HALT 对应的状态提交 resource 为 UV，表示当前受支持的停止投影范围。

HALT 投影要求本次同步连接。发送意图必须为 target_id=0，意图版本小于停止结果版本。结果协议版本不得早于当前设备版本。意图、登记和结果仍核对实例、代次、操作身份和日志顺序。

投影更新 protocol_state_version、mode、armed=false 与 UV.stopped=true。armed 和 stopped 使用 board_reported，引用本次刷盘事件。参考、位置、资源版本、能力、其他资源、液路、库存、旧任务与未决影响保持原值。停止依据不解除任务锁定，也不表示历史执行量已知。

提交仍从私存实体与事实重算完整草稿。append 和 sync 确认后才发布，重放使用同一匹配。拒绝或不确定停止结果只能保存事实，不能作为已停止的依据。

## 关键验证

关键验证覆盖先 A 后 R、停止期间查询及两板确认。失配目标和失配版本的请求须保持原运动。匹配 PMOVE 的停止须先产生原终态，再产生停止终态。原完成时刻到达后，模拟 Pico 仍只保留这组结果。重复编号、SYNC 后结果保留和显式 RECOVER 沿用原验证。解析与持久化验证覆盖成功停止、未确认拒绝、原子发布和重放。

真实文件 Worker 与模拟 Pico 验证恢复后的查询、HALT 停止事实、UV 停止提交和 RECOVER。旧任务与库存保持原规则。原 CAPS、STATE 和 UV 主路径继续回归。方案先提交，再编码；关键验证最多 3 轮。
