# RACK 查询与管理运动投影

## 范围与依赖

[设备状态提交](<device-state-commit.md>)接入 RACK 的 STATE、成功 CAPS 和管理 RMOVE 成功/UNKNOWN 终态。[模拟原语](<simulated-rack.md>)负责有限执行和原始事实，本增量将已刷盘事实投影到设备实体，供后续[振荡核心](<shake-motion.md>)使用。正式服务计划范围保持当前 4 类。

## 查询与能力

RACK 加入位置资源、运动能力及 observe 资源子集。STATE 沿用[物理值规则](<pump-state-commit.md#状态契约>)，逐项更新参考、估计位置、板计数与来源。协议版本及 RACK 资源版本不得退后。busy=true 建立 stopped=false；空闲且同版本保留原停止依据，版本变化则转为未知候选。查询不从空闲推断停止。

CAPS 沿用 STEP 数值及页链检查。verified=true 更新 RACK can_move 的 board_reported 依据，未验证能力退为未知候选。其他能力、资源、液路和平台版本保持原值。

## 管理运动结果

设备状态证据在既有单轴观测外接受操作固定为 RackMove 的 OK 或 UNKNOWN。意图的 rack_version 必须等于当前私存 RACK 版本，位移须等于终态 requested_steps，结果资源版本严格增加。完整成功要求 SW 或 BOARD、sent_steps 和 board_delta 均等于请求量；零步为 N，非零为 F。

成功沿用[单轴运动物理值规则](<platform-motion-commit.md#成功与版本>)：已知位置和板计数按确认增量更新，未知值保留候选，参考保留原依据，stopped=true 采用 command_derived。RACK 版本采用终态值；platform_version 和未报告的 protocol_state_version 保持原值。

UNKNOWN 要求 U，RACK 参考、位置、板计数及停止转为未知，保留候选，计数来源转 UNKNOWN。设备进入 FAULT、许可关闭，本次操作加入 unresolved_effects；后续查询保留未决影响。成功和 UNKNOWN 均保持其他资源、能力、平台版本、完整液路、任务和库存。

## 提交与兼容

查询和运动继续使用单个原始事实、单设备替换及 Observe 操作。意图、登记、观测须属于同一实例、代次、操作及 Pico 编号，并按顺序刷盘。出队及重放从私存设备和事实重算替换，旧资源意图及篡改替换被拒绝，有在途任务单元时保持原门禁。

状态、能力及终态采用具体投影类和静态完整表，物理值计算复用受控 DeviceStateContext。旧资源投影和旧记录保留原结果；日志信封与旧运行文件保持原值。协议原因继续沿用已登记的 AT1 开放边界。

## 验证

复用持久化用例验证 RACK 查询、能力、往返/零步、旧意图拒绝、完整成功约束、UNKNOWN 候选、同步失败保留和重放。实际文件用例使用固定 ASCII 标记 rack_state_projection，经正式设备端口执行显式参考、查询、能力、ARM 和有限运动；零步成功建立停止依据，再验证往返、同版查询保留停止和 UNKNOWN 锁定，最后重读完整发布链。

保留原 XYZ、泵、阀和固定旧日志回归。执行类型检查、构建、Schema 生成与 lint，关键测试用单 Worker/forks/8 GiB 堆。每功能最多 3 轮，方案与代码分开提交；核对实际执行项数，不能把全部跳过视为验收通过。
