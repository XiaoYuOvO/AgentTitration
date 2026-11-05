# 模拟 Z 有限运动与原始事实

## 目标与依赖

模拟 Pico 接入 MZ，为[取排液和清洗](<action-behavior.md>)的抬针、下针提供有限运动。原语和结果沿用[AT1 线协议](<../../../docs/spec/pico-protocol.md>)。本片保存原始事实，动作业务提交继续按[执行记录](<execution-records.md>)接入。

## 资源与受理

Z 初始资源版本为 1，参考为 NONE，估计位置未知，软件计数为 0。STATE Z 返回资源状态。busy 只反映本次 Z 运动，其他泵和阀状态保持原值。

REF Z 只在普通槽空闲、运动许可关闭且非 FAULT 时受理。请求版本必须匹配当前 Z 资源版本，声明位置必须处于模拟行程内。成功建立 MANUAL 参考并增加 Z 和全局状态版本。软件计数保持原值。[平台版本](<simulated-xy.md#资源与平台版本>)同时推进，旧 XY 请求随之失效。

Z 的位置范围为 -1000000 至 1000000 步，单段绝对位移最多 1000000 步。速度为 1 至 10000 raw，期限为 1 至 60000 ms。REF、MZ 和 CAPS 使用同一固定范围，采用[M1 模拟配置](<m1-contracts.md#m1-配置与夹具>)的 Z 边界。

MZ 先登记，再检查普通槽和运动许可。当前模式必须为 IDLE，参考为 MANUAL，位置已知，请求 z_version 匹配当前资源版本。开始与完成需要各增加一次 Z 与平台版本，受理前检查版本余量。终点、绝对位移、速度、期限和软件累计计数必须处于范围内。拒绝保留全部物理状态及版本。

## 有限执行与结果

成功受理后，Z 资源版本和全局状态版本各增加 1，模式为 RUNNING。模拟 Z 单元沿用现有普通槽和原执行期限。运动期间 STATE 与 PING 可用，其他普通执行请求被 BUSY 拒绝。

完整完成再增加 Z 与全局状态版本，估计位置和软件计数按带符号位移累计。结果保存 resource_version、requested_steps、sent_steps 和 board_delta，依据为 SW。非零完整结果为 F，零步为 N。原始物理参考保持 MANUAL。

期限早于模拟完成时，返回 UNKNOWN/U/UNKNOWN。requested_steps 与 sent_steps 保留原请求，board_delta 为未知。Z 参考、估计位置和软件计数失效，运动许可关闭，模式为 FAULT。

SYNC 和保活失效撤销运动许可，已受理 Z 单元仍按原期限完成。正常完成且许可已关闭时，模式为 HOLD。重复编号重放原始终态，位移和版本不重复累计。

## 能力与事实

CAPS 第 3 页报告 Z 的 STEP 能力。can_move、can_report_executed_steps、ref_required 和 verified 为 true。can_home、can_abort 和 can_halt 保持 false。模拟验证继续保持 hardware_verified=false。

M1 观测接收 MZ 非拒绝终态，载荷复用有限单轴运动字段。STATE Z 沿用资源状态观测。发送意图、登记、终态和查询通过正式设备端口及事实策略保存。[查询投影](<platform-state-commit.md>)和[管理运动投影](<platform-motion-commit.md>)在事实刷盘后显式提交设备替换。

## 代码与验证

模拟执行单元位于 shared-service/src/infrastructure/simulation，闭合观测位于 contracts/src/device-observation.ts。关键测试位于 shared-service/tests/simulation 和 shared-service/tests/device。

关键验证覆盖：

- 明确参考后两个方向移动，软件位置与计数独立累计。
- 零步、运动期间查询、普通槽互斥和同编号重放。
- 缺参考、旧版本和超行程拒绝，原状态保持。
- UNKNOWN 失效、SYNC 后原期限完成及 HOLD。
- 真实文件 Worker 保存成功与 UNKNOWN 事实，完整发布链重读且初始化字节保持。

既有三泵、双泵 PAR、UV 执行器和设备恢复路径继续回归。先执行 npm run typecheck、npm run lint 和 npm run generate。测试使用 Vitest forks、单 Worker、8 GiB 堆上限。每项功能最多 3 轮关键验证，方案与代码分别提交。
