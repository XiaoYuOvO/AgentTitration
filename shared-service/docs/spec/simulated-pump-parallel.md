# 模拟双泵 PAR 与成员事实

## 范围

模拟 Pico 接入 PMOVE SYRINGE 与 PMOVE WATER 的固定 PAR。成员顺序及线格式遵守[显式并行组](<../../../docs/spec/pico-protocol.md#显式并行组>)。该组合为[清洗液路循环](<action-behavior.md#清洗策略>)提供同板双泵执行单元。

两个成员在软件中同时启动，不拆成两条普通请求。模拟过程对应同板 ALLRUN 的逻辑范围，hardware_verified 仍为 false。跨板 MXY/WATER 组合保持 UNSUPPORTED。独立服务继续开放等待与单 UV，液量与库存由后续业务结算更新。

## 受理

PAR 使用一个请求编号，先回复登记，再校验组合与全部成员。普通槽必须空闲，运动许可和模式必须允许。两个成员均复用[泵运动检查](<simulated-syringe.md#受理与执行>)，包括参考、位置、资源版本、位移、计数、速度和期限。针筒核对当前已稳定阀版本，水泵阀版本必须为 0。

全部检查成功后，两个泵版本各增加 1，并保留同一开始时刻。任一检查失败时整组 REJECTED。两个泵的位置、计数、版本及阀输出保持原值。

## 执行与终态

一个 PAR 占用一个普通槽，SYSTEM 与 SYNC 的 active_count 为 2。两个泵均报告 busy，其他普通请求返回 BUSY。查询、CAPS 和 PING 继续。SYNC 或保活失效只撤销许可，原执行与期限继续推进。

两个模拟成员使用同一固定完成延迟。各 timeout_ms 从组受理时计算，最早期限决定组超时。完成时间等于期限时按成功处理。查询和 SYNC 不延长原期限。

正常完成时，两个泵版本各再增加 1，按各自带符号位移累计位置与软件计数。全部为 0 步时组 effect=N，否则为 F。每个成员按自己的位移确定 N 或 F，依据为 SW。组完成后按许可进入 IDLE 或 HOLD。

最早期限先于完成时间时，整组 UNKNOWN。两个成员尚未形成成功终态，均保留请求和已发送位移，board_delta 为未知。两个泵的参考、位置及计数转为未知，许可关闭并进入 FAULT。该结果不建立停止成功。

组结果包含两个 TERMINAL 成员。每个成员保留 index、operation、结果头和位移载荷。全部结束后才释放槽，last_terminal_id 更新为组请求编号。重复请求重放原登记及组结果，两个成员不重复累计。

## 能力与保存

CAPS 第 11 页的 PAR_SYRINGE_WATER 报告模拟组合已验证。unit=NONE，can_move、can_report_executed_steps、ref_required 和 verified 为 true，其余能力位为 false。组合数值边界为未知，成员按各自泵范围检查。第 10 页继续未支持。

M1DeviceObservationSchema 接入双泵 PAR 终态和 pump MEMBER 观测。成员仅接受 TERMINAL、OK 或 UNKNOWN，并保留 PMOVE 载荷。组载荷的 count 为 2，成员下标分别为 0 和 1。现有观测分支顺序保持原值。

正式端口沿用原顺序，先发出组终态，再发出两个成员观测。事实策略按原实例、通信代次、操作和请求保存独立事件。重放只保存原始事实，不更新液路、库存或旧任务。

## 验证

字节验证覆盖默认清洗的 -200000/+100000 步完整完成、双资源占用、查询保活与重复结果。错误成员版本、阀版本和越界必须整组拒绝。超时以及 SYNC 后的原期限继续推进需验证。

真实文件 Worker 与模拟 Pico 保存双泵意图、登记、两个成员及组终态。验证逐条身份关联、两个成员载荷和完整链重读，初始日志保留原字节。原单泵与 UV 执行器继续回归。

验证使用 npm run typecheck、npm run lint 和 npm run generate。关键测试按文件运行 forks、单 Worker 和 8 GiB 堆上限。每轮计数，最多 3 轮。方案先单独提交，再编码。
