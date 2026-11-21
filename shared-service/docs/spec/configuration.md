# 服务配置与初始化

## 配置职责

service.json 保存服务设置，布局、药品与库存由数据服务管理。首版只实现 JSON 编码，XLSX 是导入导出适配器。共同数据规则见[布局与药品](<../../../docs/spec/lab-data.md>)，视觉项目见[项目契约](<../../../docs/spec/vision-projects.md>)。

配置使用 schema_version=1，严格校验字段。外部相对路径以运行目录解析。任务固定动作、机械布局、标定与视觉项目快照，来源库存持续使用服务当前状态。

## 配置分组

| 分组 | 内容 |
|---|---|
| data | 机械布局与药品数据的 JSON 路径及文件格式版本 |
| serial | Windows 设备实例 ID、115200 波特率及连接参数；当前 COM 口为诊断信息 |
| devices | 资源绑定、方向、参考、行程、速度范围与已验证能力 |
| calibration | 每个泵的参考体积、脉冲对、版本与依据 |
| actions | 滴加、三类清洗、振荡和废液位置 |
| vision | C# 可执行路径、工作目录、模型目录和启动参数数组 |
| media | 视频编码器默认配置、图像采样和产物路径 |
| timeouts | 本机连接、视觉就绪、心跳及最终判断等待 |
| limits | 消息、分页、队列、记录数和文件导入上限 |
| persistence | 保留期、快照、清理与诊断分片开关 |
| access | MCP 原生命令开关及获准视觉泵操作 |
| editors | XLSX 编辑器路径和参数数组 |

凭据不进入 service.json。管理用途重载配置，数据编辑通过独立业务接口提交。

## 模拟滴定固定资源

独立模拟服务在校验运行配置时读取可选的 `data/vision-resources.json`。清单使用 `TaskAcceptanceResources` 契约，包含固定版本项目、模型和来源批次浓度快照。服务通过运行目录文件会话有界读取，校验 UTF-8、JSON、结构和项目内容哈希。文件缺失时使用空资源集，文件读取失败或校验失败时沿用运行配置的故障处理。

服务在一次启动内复用该清单。任务预览和受理按现有规则检查项目、模型、标签和批次引用，受理记录保存任务选用的固定快照。库存和设备状态继续读取权威日志。项目资源的业务管理遵循[视觉项目契约](<../../../docs/spec/vision-projects.md#项目接口>)。

## 候选设备参数

初始化按旧设备参数生成候选配置，并为每项保存依据与验证状态。库存初始为未知，用户声明后才可用。候选配置不把历史软件数值标为已验证机械范围。

| 配置 | 候选值与依据 |
|---|---|
| 来源网格原点 | X=0，Y=0.05，格位增量分别为 1 |
| 目标管 | 0 至 14，X=7.9，Y=0.2+编号×0.55 |
| 废液位 | X=7.3，Y 沿用目标编号间距；清洗策略可分别指定 |
| 目标下针深度 | 旧逻辑 Z 单位 1，用户核对后启用 |
| 废液下针深度 | 旧逻辑 Z 单位 2，用户核对后启用 |
| 安全高度 | 旧逻辑 Z=0，依赖有效参考 |
| X、Y、Z 名义换算 | 每逻辑单位 4966.125、5018.4、104550 脉冲 |
| 注射泵标定 | 参考 5 ml 对应 200000 脉冲 |
| 水泵、UV 泵标定 | 各自参考 3.5 ml 对应 200000 脉冲 |
| 注射泵容量 | 候选 5 ml，实体容量待核对 |
| 目标管默认容量 | 3 ml，可逐管配置 |
| 阀输出 | AT1 微秒脉宽。模拟取液 500 µs、排液 1500 µs，周期 20000 µs。实机输出待标定。 |
| 滴加 | 10 份，间隔 1000 ms |
| 清洗液路 | 使用[动作规格](<action-behavior.md#清洗策略>)的固定默认脉冲、速度和等待 |
| 振荡 | 候选半程 100 脉冲、原始速度 4000；实体幅度待核对 |

设备通道、接线与候选参数的来源见[外围硬件](<../../../firmware/docs/spec/peripheral-hardware.md>)。初始化时用户选择 COM 口，服务保存 Windows 设备实例 ID；启动与重连按该身份查找端口，规则见[平台适配](<windows-platform.md#设备身份与独占>)。

实机能力依赖各资源的有效行程、反馈和停止验证。未核对的行程字段保持 null，对应运动能力关闭。原超限判断和等待公式不充当实际验证。

## 软件等待默认值

全部期限用整数毫秒，检查正数和配置上限。

| 字段 | 默认值 |
|---|---:|
| service_connect_timeout_ms | 10000 |
| vision_ready_timeout_ms | 60000 |
| vision_heartbeat_interval_ms | 1000 |
| vision_heartbeat_timeout_ms | 5000 |
| vision_final_review_timeout_ms | 10000 |
| mcp_wait_timeout_ms | 30000 |
| max_client_wait_timeout_ms | 120000 |

心跳超时大于发送间隔。连接与启动采用同一总等待截止点，不因重试重新累计完整期限。

这些值是软件初值，不表示机械响应指标。AT1 登记、同步、执行和停止期限需经目标板实测后固定，并满足单调时钟的回绕约束。依赖范围见[停止契约](<../../../docs/spec/at1-control.md#期限编号与开放条件>)。

## 资源默认值

以下值用于首版有限资源控制，均可通过管理配置调整。硬件行程、速度和设备单元期限独立校验。

| 配置项 | 默认上限或值 |
|---|---:|
| 普通 HTTP/WS 业务消息 | 1 MiB |
| JSON/XLSX 导入文件 | 16 MiB |
| 单次导入记录 | 10000 条 |
| 单个视觉项目终点 | 100 个 |
| 名称与标识文本 | 256 字符 |
| 说明文本 | 4096 字符 |
| 实验计划动作 | 1000 条 |
| 次数或滴加份数 | 10000 |
| 单个等待动作 | 86400000 ms |
| 查询页默认条数 | 50 |
| 查询页最大条数 | 200 |
| 单个日志查询响应 | 1 MiB，超出时继续分页 |
| WS 待发队列 | 512 帧且总计不超过 8 MiB |
| `device_queue` 初始化保留值 | 128 |
| 普通进程内请求登记 | 100000 条 |
| 紧急停止登记保留区 | 256 条 |
| 并发客户端 | 32 |
| 详情保留 | 90 天 |
| 空闲维护检查 | 3600000 ms |
| 状态快照触发 | 1000 条关键记录或 30000 ms |

当前 AT1 端口最多保存 32 条活跃设备请求。请求容量用完时拒绝新的普通写入，保留已登记标识。急刹与故障停止使用独立保留区，确切控制准入由 AT1 操作矩阵统一定义。

WS 超限关闭连接，客户端重新取快照。普通队列满返回明确错误，未登记的操作不会在稍后隐式执行。诊断队列单独有界，默认 4096 条或 16 MiB，超出时公开丢失计数。

XLSX 导入同时限制解压后内容 64 MiB，禁用公式求值和外部链接。首次实现只读取固定表结构的单元格值。单元格、数组和字段长度由同一 schema 限制。

## 配置生效

普通服务设置在每次新任务受理前读取并校验。任务已固定的参数保持不变。校验失败保留上次有效状态，但拒绝基于无效新配置创建任务。

机械绑定、标定和串口参数需要空闲边界，并使受影响物理依据重新核对。有未结束任务依赖旧绑定时，先明确处置该任务，再切换连接。

心跳、访问权限、队列与保留策略属于服务运行设置，通过明确重载生效。已建立的等待截止点保持原值，新等待采用当前设置。任务的业务与机械快照继续固定。缩小上限低于当前占用时，保留现有记录并阻止新增，不删除在途操作或去重记录。

数据服务管理的 JSON 不通过普通配置重载导入。药品、库存、位置和项目修改使用有版本的业务操作。

## 初始化与 CLI

CLI 入口为 agent-titration，使用显式 --runtime 指定运行目录。发布入口见[插件交付](<../../../dsh/docs/spec/build-delivery.md#包与入口>)，命令能力如下：

| 命令组 | 行为 |
|---|---|
| init | 检查新目录，创建候选配置、数据文件、凭据和起始日志基线 |
| service run | 持锁启动服务 |
| service status | 发现并查询实例、恢复与设备状态 |
| task preview | 读取 JSON 计划并查询预览，不创建任务 |
| task submit | 使用原实例与请求标识异步受理模拟任务 |
| task status | 按明确 task_id 查询已提交状态 |
| task pause、task resume、task cancel | 使用 `--task-id`、`--service-instance-id` 和 `--expected-task-version` 管理全等待任务。显式恢复预算已修订的滴定时还需 `--expected-plan-revision` 和 `--pause-id`。可提供 `--request-id` |
| task revise-budget | 使用上述任务、版本与暂停位置参数，提供 `--declared-current-volume-ml`、`--additional-budget-ml`、`--reason` 和 `--authorization-source`。可用 `--resume-after-revision` 一并修订和恢复。[预算管理入口](<titration-budget-management.md>) |
| request status | 查询原用途与 request_id 的受理记录 |
| service stop | 管理用途请求退出，无未结束任务或未决设备影响时才受理 |
| config validate | 只检查配置与资源引用 |
| config reload | 使用管理凭据提交重载 |
| data export | 导出固定版本与编辑基线，格式为 json 或 xlsx |
| data import | 校验导入差异，全部通过后统一提交 |
| data edit | 导出 XLSX、打开编辑器、等待回车后自动导入 |
| inventory replenish | 明确同批补充量 |
| inventory count | 提交当前绝对库存盘点 |
| inventory replace-batch | 明确换批与初始库存 |
| credentials rotate/revoke | 保存新用途凭据或撤销旧凭据 |
| reconciliation list/get/submit | 查询与提交现场核对 |

init 不覆盖已有运行数据。已存在有效目录时报告其状态；缺失或不完整的既有权威数据按恢复问题处理。

初始化生成 vision、mcp 和 management 三类独立随机令牌，每个至少 32 字节随机量。保存到专用凭据存储，CLI 返回用途与配置位置。日志和普通查询不返回令牌原文。

credentials/access.json 采用严格 schema_version=1，entries 固定包含 vision、mcp、management。每项保存 token、credential_version、status、updated_at。credential_version 初始为 1；status 为 active 或 revoked；时间为 RFC 3339。token 使用至少 32 字节随机量的无填充 base64url。撤销后 token 可为 null，active 时必须存在。文件只在凭据管理和认证适配内部读取。

M1 的 ServiceConfig 使用本规格的分组名称，包含 schema_version、data、serial、devices、calibration、actions、vision、media、timeouts、limits、persistence、access、editors。真实未验证范围和外部可执行路径可为 null。模拟执行另固定[M1 快照](<m1-contracts.md#m1-配置与夹具>)，不会以模拟能力补齐真实配置。

数据写入连接持锁服务。CLI 不绕过服务直接改实时库存。文件导出、离线校验与初次初始化可在无设备连接时执行。

CLI 的 init 在无服务连接时初始化运行目录。M1 初始化默认为模拟模式，mock=false 返回 UNSUPPORTED_MODE。调用形式为 init --runtime <目录>，可显式传 --mock。初始化输出 RuntimeInitializationResult，状态与固定代码均为闭合枚举。成功只返回运行目录、配置位置、凭据位置和用途，退出码为 0。失败退出码为 1，输出不包含令牌或候选内容。

service status、task preview、task submit、task status、request status 按[M1 调用映射](<m1-contracts.md#http-与-cli-调用切片>)连接已有服务，不自动启动或重启。结果沿用 ClientResult JSON。提交需 --confirm 和原 --service-instance-id，可传 --request-id。计划路径用 --plan，查询分别用 --task-id、--purpose 与 --request-id。凭据从受限适配器读取。

`service run --runtime <目录>` 提供[M1 独立启动](<runtime-directory.md#m1-独立启动>)。可显式传 `--mock`，`mock=false` 返回 `UNSUPPORTED_MODE`。恢复成功后开放[等待服务](<runtime-wait-service.md>)。无恢复阻塞时，按[模拟设备装配](<runtime-uv-service.md>)准备设备。前台进程持续运行，接受 Ctrl+C 或[管理停机命令](<service-shutdown.md#cli>)，退出时输出 `RuntimeServiceResult`。

### M1 初始化文件

ServiceConfigSchema 在 contracts 中定义严格对象。真实候选与模拟快照分别保存，配置包含以下字段。

| 分组 | M1 字段与初值 |
|---|---|
| data | layout_path、catalog_path、inventory_path、simulation_snapshot_path、simulation_device_id、format_version；路径指向规划数据文件和 config/simulation.json，设备 ID 为独立 UUID，版本为 1 |
| serial | device_instance_id=null、baud_rate=115200 |
| devices | basis=historical_candidate、hardware_verified=false、resources；各资源保存板、通道、方向和名义换算，行程、速度范围与操作期限为 null，能力关闭 |
| calibration | 各泵保存身份、版本、参考纳升、参考脉冲及 historical_candidate 依据，hardware_verified=false |
| actions | 针筒容量、滴加、三类清洗和振荡；清洗初始配置保留旧固件的 `intake_duty_u16=1635`、`dispense_duty_u16=4918` 和 `period_us=20000` 作为待核实参考；模拟设备执行使用微秒脉宽字段 |
| vision | executable、working_directory、model_directory 为 null，args=[] |
| media | artifacts_path=artifacts/tasks，video_encoder=null、image_sampling=null |
| timeouts | 本规格全部软件等待字段及默认值 |
| limits | 计划、消息、导入、分页、队列与客户端的默认上限 |
| persistence | detail_retention_days=90、maintenance_interval_ms=3600000、snapshot_record_count=1000、snapshot_interval_ms=30000 |
| access | mcp_native_enabled=false、vision_native_allowed=false |
| editors | xlsx_executable=null、xlsx_args=[] |

候选布局包含目标管 0 至 14、1 个相机位和 15 个废液位。位置沿用候选参数表。来源目录的 drugs 与 batches 初始为空；sources 包含共用水源和 UV 源，各自分配独立 UUID，容量为 null。入口绑定指向这 2 个真实候选来源。库存视图保存同一来源 ID、version=1、knowledge=unknown、remaining=null、reserved=0/1、basis=null、evidence_ids=[]。该视图不能作为模拟库存。

独立模拟快照由现有夹具工厂生成，保存到 config/simulation.json。模拟初始化草稿分配独立设备与声明 UUID。设备采用 UNSYNCED，物理状态和能力均为 unknown，液路未初始化。模拟库存使用既有 4 来源夹具，证据引用本次声明。草稿通过[首次日志初始化](<persistence.md#首次模拟日志初始化>)写入权威日志。初始化不连接设备。

全部候选先在内存中构造并校验。目录装配先取得本机 NTFS 独占权，再判定目录状态。空目录及只含锁承载目录的目录可初始化。新目录的上级目录须已存在。装配在 lease 的规范路径下逐级创建规划子目录，再启动真实追加 Worker。journal/publications 随新目录预建，初始为空，供后续发布候选使用。

文件按配置、布局、来源目录、库存视图、模拟快照和用途凭据的顺序独占创建。每个文件同步、关闭并重读后继续。全部候选成功后，最后初始化并发布权威日志入口。装配随后关闭文件会话并释放目录独占权，成功才返回 initialized。

已有数据时，装配只读校验配置及其引用文件、凭据和已发布日志。装配同时核对布局绑定与来源库存 ID。配置中的模拟设备及全部模拟来源必须已在日志中初始化。全部通过则返回 already_initialized，令牌与原文件保持原值。缺少 journal/publications 的既有初始代次仍可读取，init 不补建该目录。缺失、不完整、损坏或无效引用返回 recovery_required。已被持有的目录返回 occupied。初始化不根据入口缺失补建权威数据。

任一写入或发布失败后，装配保留全部文件并停止。会话正常关闭后才释放目录独占权；会话失效时保留登记，拒绝释放。输出采用固定失败代码，原始故障留在内部结果，不输出凭据内容。

关键验证覆盖真实 CLI 首次初始化、类型化文件与日志重建、重复调用和旧令牌保留。新目录验证 publications 初始为空，并由绑定同一 lease 的真实追加 Worker 准备候选。既有目录缺少 publications 时，验证只读校验成功且目录仍缺失。失败用例覆盖不完整目录、目录占用及不支持的模式。检查命令和验证轮数遵守[功能交付约定](<../../../AGENTS.md#功能交付与验证>)。

## C# 启动与编辑器

vision 配置保存可执行文件绝对路径、工作目录和启动参数数组。以参数数组启动，不拼接 shell 命令。

C# 桥接接收 --at-runtime，使用显式配置的 vision 凭据连接服务。项目通过已认证协作上下文交付，命令行不传令牌或完整项目 JSON。

已有空闲可用连接时直接交付项目。没有已连接程序时启动，被其他项目占用时等待处置。新进程重复启动与连接等待共用单次启动协调器。加载失败暂停步骤，程序继续由用户管理。

XLSX 编辑器同样使用可执行文件和参数数组。未配置时使用操作系统关联程序。启动成功后等待终端回车，文件仍被占用或校验失败时保留文件并返回原因。

## 平台验收与后续

配置校验覆盖版本、严格字段、引用、单位、候选与验证状态、重载边界和上限缩小。Windows 锁、目录身份、进程创建和文件原子发布遵守[平台适配](<windows-platform.md>)及其验收要求。

实机能力开关由反馈、停止和计数验证决定。操作前置校验与停止期间存储失效处置遵守[AT1 停止契约](<../../../docs/spec/at1-control.md>)。软件默认值可在联调后通过配置调整，调整保持当前文档与配置 schema 一致。

## AT1 软件模拟

模拟 profile 使用独立身份与明确的模拟标记。服务公开 device_mode=simulated、hardware_verified=false。模拟 CAPS 的 verified 只属于该模拟连接，不能写入真实资源验证依据。

| 参数 | 默认值 |
|---|---:|
| max_frame_bytes，含行结束符 | 4096 字节 |
| RX 缓冲 | 8192 字节 |
| TX 队列 | 64 帧且不超过 32768 字节 |
| 每调度步 RX/TX 预算 | 各 512 字节 |
| 登记确认等待 | 250 ms |
| SYNC 等待 | 1000 ms |
| 板级事务等待 | 500 ms |
| 停止等待 | 1000 ms |
| 输出阻塞期限 | 1000 ms |
| PING 间隔 | 500 ms |
| 保活窗口 | 3000 ms |
| 最大普通操作期限 | 60000 ms |
| 普通模拟运动时长 | 100 ms |
| 长段竞争测试时长 | 1000 ms |
| B1/B2 停止反馈延迟 | 5/10 ms |
| 活跃设备请求上限 | 32 条 |
| 控制待选描述 | 16 条 |
| 诊断待选描述 | 16 条 |
| 停止预留编号 | 1024 个 |

模拟初值为接收编号 0、通信 UNSYNCED、运动模式 UNARMED、运动许可关闭。板模型明确静止。测试提供 MANUAL 与 NONE 两组参考状态。阀输出初值为 null。

| 模拟资源 | 位置范围与原始速度 |
|---|---|
| X、Y、Z、CAMERA、RACK | -1000000 至 1000000 脉冲；单次绝对值不超过 1000000 |
| SYRINGE | 0 至 200000 脉冲；单次绝对值不超过 200000 |
| WATER、UV | -1000000000 至 1000000000 脉冲；单次绝对值不超过 1000000 |
| 全部运动资源 | speed_raw 为 1 至 10000；零脉冲仍执行准入检查 |
| VALVE | 500 至 2500 µs；模拟取液 500 µs、排液 1500 µs |

模拟 Z 安全高度为 0 脉冲。初始参考状态与布局满足安全高度条件。注射泵正方向取液、负方向排液；取排阀输出由模拟配置明确绑定。

模拟控制板按配置运行时长生成有符号计数，counter_source=COMMAND。speed_raw 不解释为脉冲每秒。Pico 状态机和控制板状态机分别推进，覆盖 Pico 复位后控制板仍运行。

故障计划可按方向、操作、帧类型、成员和触发次数定位。覆盖拆包与粘包、CRC 损坏、A/R 丢失、输出阻塞、断连、复位、停止未知、计数未知与第二成员启动失败。随机扰动保存 seed。
