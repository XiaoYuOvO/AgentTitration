# 模拟 RACK 有限运动与原始事实

## 范围

本增量为[振荡运动核心](<shake-motion.md>)接通 RACK 的模拟原语，遵守[AT1 协议](<../../../docs/spec/pico-protocol.md>)和[动作行为](<action-behavior.md#振荡>)。复用原模拟普通槽、设备端口及发送事实策略。业务进度、预留和结算在原始事实可达后接入，正式服务计划集合保持原范围。

## 资源与前提

RACK 初始版本为 1，参考为 NONE，估计位置未知，软件计数为 0。STATE RACK 复用资源查询字段，busy 仅表示 RACK 单元。REF RACK 沿用普通槽空闲、许可关闭、非 FAULT 和版本匹配规则，成功声明 MANUAL 位置并推进 RACK 及全局版本；软件计数保持原值，平台及其他资源不变。

CAPS 第 8 页报告 STEP 能力，范围为 -1000000 至 1000000 步，单段绝对位移最多 1000000 步，速度为 1 至 10000 raw，期限为 1 至 60000 ms。can_move、can_report_executed_steps、ref_required 和 verified 为 true；回零、受控停止与故障停止能力保持 false。软件验证不改变 hardware_verified=false。

RMOVE 登记后要求普通槽空闲、IDLE、已许可、可信 MANUAL 参考和已知位置，请求 rack_version 匹配当前版本。受理前校验终点、位移、速度、期限、累计计数及两次版本推进的余量。拒绝保留物理状态及版本。位置检查复用现有 XY 有限轴门禁，保持各自资源选择。

## 终态与事实

受理与完成分别推进 RACK 和全局版本，平台版本保持原值。完整完成累计带符号位置和软件计数，保存 resource_version、requested_steps、sent_steps、board_delta；非零结果为 F，零步为 N，依据为 SW。

期限早于模拟完成时返回 UNKNOWN/U/UNKNOWN，保留请求和 sent_steps，board_delta 未知；RACK 参考、位置、计数失效，关闭许可并进入 FAULT。SYNC 或保活失效仍保留原单元和原期限；完整成功且许可已撤销时进入 HOLD。重复编号重放原始终态，位移与版本只累计一次。

M1 观测增加操作固定为 RackMove 的有限单轴终态，复用原字段载荷。终态 reason 沿用 ResultHead 的 AT1 扩展 Identifier 边界，接收对端原始原因，不收窄为模拟 Pico 的内部拒绝枚举；M1RackResultSchema.reason 在[开放边界检查表](<../../../scripts/open-error-boundaries.mjs>)单独登记该来源。事实通过正式文件 Worker、模拟字节 Worker 和日志策略保存，按实例、代次、操作及 Pico 编号关联。此阶段仅保存事实，业务设备和库存保持原值。

## 验证

关键验证覆盖往返和零步、当前版本与状态、槽互斥、重复编号、参考/行程拒绝、UNKNOWN 失效以及 SYNC 后原期限完成。正式端口验收保存 CAPS、STATE、成功与 UNKNOWN，核对发送意图、登记及终态顺序，再重读完整发布链并核对初始化字节。原 Z、XY 及模拟设备关键路径回归。

方案与代码分开提交，每功能最多 3 轮关键验证。沿用类型检查、构建、Schema 生成和 lint；测试采用 Vitest forks、单 Worker 及 8 GiB 堆上限。
