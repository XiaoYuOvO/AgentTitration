# 模拟 XY 定位与平台查询

## 目标与依赖

模拟 Pico 接入 MXY 和 STATE PLATFORM，为取排液与清洗提供来源、目标和废液位定位。执行继续遵守[动作行为](<action-behavior.md>)和[AT1 工程约束](<../../../docs/spec/at1-engineering.md>)。Z 抬针使用[有限 MZ](<simulated-z.md>)。

## 资源与平台版本

X、Y 初始版本为 1，参考为 NONE，估计位置未知，软件计数为 0。REF X、REF Y 沿用 Z 的空闲、许可关闭和版本检查。成功声明 MANUAL 参考，保留原软件计数。STATE X、STATE Y 返回原单资源字段。

X、Y 的位置范围为 -1000000 至 1000000 步，单次绝对位移最多 1000000 步。两个速度各为 1 至 10000 raw，期限为 1 至 60000 ms。CAPS、REF 和运动共用固定范围。

平台版本初始为 1。X、Y、Z 的成功 REF 各增加一次平台版本。MXY 与 MZ 在开始和结束时各增加一次平台版本。拒绝保持平台版本，查询不推进版本。泵、阀和许可控制保持平台版本原值。

REF 需要一次版本余量，运动需要两次。平台和参与资源均须有余量，才能受理。MXY 同时推进 X 与 Y 的资源版本，零位移分量也保留同一单元的版本变化。

## 受理与执行

MXY 先登记，再检查普通槽。只有运动许可有效、模式为 IDLE 时，才接受运动。platform_version 必须匹配当前平台版本。X、Y、Z 均须有 MANUAL 参考及已知位置。Z 必须处于 0 步安全高度；不满足时返回 INVALID_STATE，不隐式抬针。零步同样检查全部门禁。

两个分量在启动前一并检查行程、速度和软件计数。任一不符时整条请求拒绝，状态和版本均保持。受理后只建立一个普通执行单元。X、Y 为 busy，Z 保持原位置。STATE、CAPS 和 PING 可在运动期间继续。

成功结果依据为 SW。两个请求量分别保留，dx_sent、dy_sent 等于各自请求量。xl_board_delta 和 xr_board_delta 均为软件确认的 dx，y_board_delta 为 dy。完整非零运动为 F，全零为 N。两轴估计位置和计数按各自有符号位移累计。

期限早于模拟完成时间时，返回 UNKNOWN/U/UNKNOWN。请求量和 sent 字段保留，3 项 board_delta 为未知。X、Y 参考、位置与计数失效，Z 保持原值。许可关闭并进入 FAULT。

SYNC 和保活失效继续沿用原单元和原期限。许可关闭后正常完成进入 HOLD。同编号请求重放原终态，位移与版本只累计一次。正目标停止、跨板 MXY/WATER PAR 继续按各自入口接入。

## 查询、能力与事实

STATE PLATFORM 保存全局状态版本、平台版本及 X、Y、Z 的参考和估计位置。z_safe 只在 Z 参考为 MANUAL、位置为 0 且无 Z 在途运动时为 true。该字段不替代运动许可和资源门禁。

CAPS 第 0、1、2 页分别报告 PLATFORM、X、Y 已验证的软件定位能力。unit 为 STEP，范围沿用同一轴边界。can_move、can_report_executed_steps、ref_required、verified 为 true。can_home、can_abort、can_halt 保持 false。hardware_verified 保持 false。

M1 观测接收 MXY 非拒绝终态，保存 AT1 的完整 8 字段载荷。平台查询使用既有 STATE 终态载荷。X、Y 单资源查询继续产生资源状态观测。发送意图、登记和观测通过原事实策略刷盘。[查询投影](<platform-state-commit.md>)和[管理运动投影](<platform-motion-commit.md>)随后显式提交设备替换，液路和库存保持原值。

## 代码与验证

代码位于 shared-service/src/infrastructure/simulation，公共观测位于 contracts/src/device-observation.ts。单元测试位于 shared-service/tests/simulation，真实文件集成位于 shared-service/tests/device。

关键验证覆盖：

- 两方向 XY 定位、零步、单资源及平台查询和同编号重放。
- Z 非安全高度拒绝，显式抬针后可定位，旧平台版本拒绝。
- 任一轴缺参考或超行程时整条拒绝。
- SYNC 后原截止点 UNKNOWN、两轴失效及保活失效后原单元完成。
- 真实端口保存完整 MXY 结果、平台查询和原请求关联，完整发布链可重读。

既有 Z、三泵与双泵 PAR、设备恢复及 UV 执行器继续回归。先执行 npm run typecheck、npm run lint 和 npm run generate。关键测试使用 Vitest forks、单 Worker 和 8 GiB 堆上限。每项功能最多 3 轮关键验证，方案与代码分别提交。
