# 模拟无活动 HALT 与停止依据

## 范围

模拟设备接入 HALT 0,state_version 及正式结果。observe 保留 UV 停止投影，[三泵停止确认](<pump-stop-commit.md>)通过显式操作扩大提交范围。模拟停止完成后可显式 RECOVER 返回 UNARMED。行为遵守[HALT 契约](<../../../docs/spec/at1-control.md#halt-设备停止与控制竞争>)。

[独立模拟 UV 服务](<runtime-uv-service.md>)使用无活动 HALT 建立准备依据。主机结果解码同时覆盖指定 PMOVE 目标的 HALT。CAPS 的 can_halt 保持 false，直到模拟执行与停止处置均可用。

## 模拟停止事务

Pico 先登记并发送 A。target_id 非 0 时返回 UNSUPPORTED。已有停止事务时返回 BUSY；存在普通单元时返回 TARGET_MISMATCH；空槽但版本不符时返回 STALE_STATE。参数组合由既有命令解码校验。版本耗尽时拒绝。以上拒绝保持原许可、运动和模式。

校验成功后，同一调度步骤撤销许可并进入 HALTING。独立停止事务保存请求、两板状态与确认期限。模拟 B1 在 5 ms 后确认，B2 在 10 ms 后确认。查询、CAPS 和 PING 继续；普通运动、REF、ENABLE、ARM 和 RECOVER 在停止完成前返回 BUSY。

两板确认后，停止事务进入终态。无未解决故障时进入 HOLD，原 FAULT 保持。结果使用 OK、reason=NONE、effect=F、basis=BOARD；payload 包含本次状态版本和两板 CONFIRMED。target_id=0，目标操作、阶段和结果均为 NONE，target_data 为 null，线编码为 -。

无活动 HALT 不生成普通目标，不改变 last_terminal_id。最近停止请求单独保留，PING、STATE 和 SYNC 不覆盖其结果。重复相同编号返回原登记与结果，不再停止。该缓存只提供本片已支持的重复编号重放。

RECOVER 仍先检查空槽和版本。只有停止已确认、mode=HOLD 且无未解决故障时，匹配 state_version 与 profile_version=1 的 RECOVER 才返回 UNARMED。运动许可继续关闭。故障及未知执行量保持原有处置要求。

## 结果与事实

HALT 结果保留状态版本、模式和两板停止状态。成功结果要求 F、BOARD、两板 CONFIRMED 及 HOLD 或 FAULT 模式。FAILED 和 UNKNOWN 保留原始停止状态及结果依据。

无活动目标结果要求空目标字段。指定 PMOVE 的结果要求正目标编号、TERMINAL 阶段和原单元的终态码。解码器使用 PMOVE 的结果格式解析附带的原单元证据。其他普通目标的结果保持未支持。验收核对 HALT 成功与原单元执行量未知可同时成立、缺失原单元证据时拒绝结果，以及无活动目标的既有解码。

M1DeviceObservationSchema 增加无活动 HALT 和 RECOVER 终态。reason 沿用 AT1 外部扩展边界。DeviceStateObservationSchema 只接受成功且两板确认的无活动 HALT。RECOVER 只作原始事实；当前模式与许可仍由新鲜 SYSTEM 查询更新。

## UV 停止投影

终态投影按 NativeOperation 使用静态完整处理器表，CAPS 与 HALT 的具体载荷保持关联。HALT 对应的状态提交 resource 为 UV，表示当前受支持的停止投影范围。

HALT 投影要求本次同步连接。发送意图必须为 target_id=0，意图版本小于停止结果版本。结果协议版本不得早于当前设备版本。意图、登记和结果仍核对实例、代次、操作身份和日志顺序。

投影更新 protocol_state_version、mode、armed=false 与 UV.stopped=true。armed 和 stopped 使用 board_reported，引用本次刷盘事件。参考、位置、资源版本、能力、其他资源、液路、库存、旧任务与未决影响保持原值。停止依据不解除任务锁定，也不表示历史执行量已知。

提交仍从私存实体与事实重算完整草稿。append 和 sync 确认后才发布，重放使用同一匹配。拒绝或不确定停止结果只能保存事实，不能作为已停止的依据。

## 关键验证

关键验证覆盖先 A 后 R、停止期间查询和两板确认前无成功。错误版本及非空槽拒绝需保持原运动。重复编号、SYNC 后结果保留和显式 RECOVER 均需验证。解析与持久化验证覆盖成功停止、未确认拒绝、原子发布和重放。

真实文件 Worker 与模拟 Pico 验证恢复后的查询、HALT 停止事实、UV 停止提交和 RECOVER。旧任务与库存保持原规则。原 CAPS、STATE 和 UV 主路径继续回归。方案先提交，再编码；关键验证最多 3 轮。
