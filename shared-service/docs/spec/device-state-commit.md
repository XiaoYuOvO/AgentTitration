# 新鲜设备状态提交

## 目的与范围

恢复后的设备状态为 unknown。新连接的 STATE、CAPS 与无活动 HALT 观测先作为事实刷盘，再通过 device_state_committed 更新设备实体。该路径为独立模拟设备启动提供状态基础。

当前支持 SYSTEM、[ARM成功许可](<arm-state-commit.md>)、[三泵状态及能力](<pump-state-commit.md>)、[平台与三轴状态及能力](<platform-state-commit.md>)、[RACK 查询与管理运动](<rack-state-commit.md>)和[无活动 HALT 停止依据](<idle-halt.md>)。[管理阀输出](<valve-state-commit.md>)更新液路输出依据，[管理针筒结果](<syringe-state-commit.md>)更新运动状态并撤销失效内容。[独立模拟 UV 服务](<runtime-uv-service.md>)使用状态投影准备本次连接。恢复阻塞时保留[软件等待服务](<runtime-wait-service.md>)。

## 契约

JournalEventType 增加 DeviceStateCommitted，值为 device_state_committed。DeviceStateOperation.Observe 的值为 observe。

DeviceStateCommit 与 DeviceStateRecord 使用闭合 Schema。payload 按 operation 保持判别关联，并包含 mock=true、resource、service_instance_id 和 communication_generation。observe 的 resource 为 SYSTEM、SYRINGE、WATER、UV、X、Y、Z、RACK、PLATFORM、VALVE 或 PAR_SYRINGE_WATER。双泵能力规则由[添加运行准备](<runtime-add-service.md#water-与双泵能力依据>)维护。[三泵停止确认](<pump-stop-commit.md>)使用 confirm_pump_stop，其 resource 为 SYSTEM。correlation 使用该操作的 operation_id、communication_generation 和 pico_request_id。input_event_ids 只含本次状态事实的日志 event_id。settlement_keys 为空。changes 只含一个已有设备的更新。

设备存储 version 和 device_state_version 均增加 1。当前版本达到安全整数上限时拒绝构造。声明不能创建实体。记录的 service_instance_id 必须等于 payload 中的实例，入队和重放均验证该绑定。

## 事实与当前状态

提交引用已刷盘的查询、ARM成功许可、无活动 HALT、成功 VALVE 或管理运动终态。查询覆盖 SYSTEM、泵、三轴、RACK、平台及对应 CAPS。管理运动接入针筒、MXY、MZ 与 RMOVE。原实例、原通信代次、观察代次及操作身份必须一致。意图和 protocol_registered 均须已刷盘，顺序为意图、登记、观测。STATE 核对资源，CAPS 核对请求页，HALT 核对无活动目标及版本关系。VALVE 核对输出、稳定时长与阀版本。管理运动核对本次私存依赖版本及请求位移。具体规则由投影类提供。

ARM核对当前Unarmed和可信未许可、请求协议版本及终态版本增长，具体规则见[许可投影](<arm-state-commit.md>)。SYSTEM 观测必须报告通信已同步。设备尚无通信代次时，可绑定本次代次；已有代次时必须相同。资源和平台提交要求设备已绑定相同代次。协议状态版本、本次资源版本及平台汇总版本均不得退后。已有在途任务单元时，事实仍可保存，设备状态提交被拒绝。

入队只复制和校验固定输入。出队时从私存实体与事实重算完整替换值。调用方给出的替换值必须逐项一致，只有对应观测支持的状态可变更。库存和任务保持原值。旧实例或旧代次的事实不能恢复当前物理依据。

## 状态投影

SYSTEM 更新通信代次、通信状态、协议状态版本、mode 和 armed。armed 使用本次事件作为 board_reported 依据。ARM成功终态直接发布Idle和可信许可，采用command_derived依据。两种投影均保持资源、能力、液路和未决影响原值。

泵状态观测更新协议状态版本和本次泵资源版本。reference 的已知值采用 board_reported。estimated_steps 采用 command_derived。board_steps 在 COMMAND 来源下采用 command_derived，在 ENCODER 来源下采用 board_reported。UNKNOWN 来源的板计数保持 unknown。模拟观测不建立 measured 或实机能力依据。

新观测缺少位置或参考值时，该项转为 unknown。旧已知值作为 candidate 保留，原未知候选保持原值。unknown_reason 使用 evidence_invalidated。新状态引用当前日志事件和新主机版本。

busy=true 可以确认 stopped=false。busy=false 且资源版本未变时保留原停止依据。资源版本变化时，stopped 转为 unknown 并保留旧候选。busy=false 不能单独确认 stopped=true。其余资源、能力、液路、库存、未决影响和旧任务均保持原值。该提交不解除人工核对或运动门禁。

泵 CAPS 只更新对应泵的能力或其未知候选，规则见[三泵能力投影](<pump-state-commit.md#能力契约>)。停止与参考依据保持原值。[平台与三轴投影](<platform-state-commit.md>)采用同一物理值规则，平台汇总按版本变化撤销旧明细依据。

无活动 HALT 通过 observe 保留[UV 停止投影](<idle-halt.md#uv-停止投影>)。显式 confirm_pump_stop 建立[三泵停止依据](<pump-stop-commit.md>)。两种操作都关闭许可并采用终态模式。提交操作和具体终态分别使用静态表分派。在途实体门禁继续保留，停止事实仍可独立保存。

管理 VALVE 终态更新液路输出和阀版本，采用 command_derived 依据。原针筒内容保留，管理切换清除清洗跳过依据。完整替换规则见[阀输出状态提交](<valve-state-commit.md#液路替换>)。

管理 PMOVE SYRINGE 更新针筒运动状态。非零运动撤销旧内容依据，UNKNOWN 保留候选并建立未知影响。具体规则见[针筒结果投影](<syringe-state-commit.md>)。[管理 XY/Z 结果](<platform-motion-commit.md>)更新对应运动依据及版本，保留整个液路。[RACK 查询与管理运动](<rack-state-commit.md>)采用同一物理值规则，保持平台版本及整个液路。

## 原子性与重放

状态提交复用 JournalWriter 的队列、版本检查、提交去重、append 和 sync。同步成功后才发布新设备实体。写入失败保留原状态，并沿用存储冻结规则。

提交校验器、日志校验器和重放器增加静态完整处理器。重放使用同一事实匹配与状态构造。状态记录不能经 recordFact 写入。生成命令发布新提交与记录 Schema。

## 代码与验证

[公共契约](<../../../contracts/src/device-state-commit.ts>)定义提交与输入。应用层的受控 DeviceStateContext 校验并冻结输入。SYSTEM 与 UV 投影使用具体类和静态表。持久化层只从已刷盘索引构造输入并核对结果。

关键验证覆盖恢复后的新鲜 SYSTEM/UV 提交和事实绑定。同步前不可见、同步失败保留旧值及整链重放均需验证。真实文件 Worker 与模拟 Pico 验证查询事实进入恢复写入器。旧初始化、恢复与 UV 路径继续回归。

验证命令为 npm run typecheck、npm run lint 和 npm run generate。关键测试按文件使用 Vitest forks、单 Worker 和 8 GiB 堆上限。方案先单独提交，代码通过验证后再提交。
