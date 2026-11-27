# 本机客户端接口

## 管理 CLI 的帮助与运行诊断

`agent-titration --help`、`agent-titration task -h` 和具体命令的 `--help` 在没有运行目录和服务时列出匹配的操作、用途、参数和用例。已有业务命令保留单行 JSON 输出。HTTP 成功时仍以业务回执判定退出状态。已受理、进行中或已成功的请求返回 0，失败返回 1，登记结果未知或写入送达不明返回 2。任务已受理仅表示收到任务号，实验终态应从任务状态读取。回执保留服务实例和原请求号，可用 `request status` 核对。

`service logs --runtime <目录>` 以管理身份查询 `GET /v1/diagnostics/timeline`，输出中文时间线。查询固定首次读取的已持久化边界，游标续读，报告该边界及因保留策略缺失的历史范围。采用 `--offline` 时只读已停服务的目录。支持 `--format text|json|jsonl`、ISO 时间起止、服务实例、通信代次、设备、任务号、原请求号、Pico 原号及条数。每条含时间、事件序号、动作、结果、已知原因和关联标识。补查须区分原操作及补查本身，重复补查提供次数和时间范围。输出仅投影诊断字段。已有 `task logs` 仍按任务查询。

管理 CLI 的 `task preflight --runtime <目录> --plan <文件> --revision <草稿修订> --purpose mcp|management --mock|--pico-field` 查询同一计划预检。默认中文表格按来源列出计划耗量、其中清洗耗量、当前余量、已预留量、缺口及使用的标定版本。未取得的量显示“未知”。`--format json` 输出服务回执。预检通过退出 0，有阻碍退出 1。

`service diagnostics --runtime <目录>` 以管理身份查询 `GET /v1/diagnostics/incidents`。输出中文补充诊断或 `--format json`，包含近期请求拒绝、服务异常、启动失败及已有存储诊断的未落盘证据。有限滴定段持久化被拒绝时，列出已采集的校验阶段、原因码、最后落盘序号、未落盘的 PMOVE 与 ABORT 原号、目标、计数及依据，提示按原号核对。服务已停时用 `--offline` 读取最近保存的诊断快照。旧快照缺项显示未记录。补充诊断及其截断计数不参与设备终态和业务结算。[证据范围与保留上限](../../shared-service/docs/spec/persistence-and-recovery.md)

## 范围

本契约由共享服务、MCP 适配器、C# 视觉软件和管理客户端共同遵守。权限见[客户端权限](<client-access.md>)，一致性见[请求一致性](<request-consistency.md>)，输入见[动作对象](<plan-contract.md>)与[数值规则](<numeric-contract.md>)。

MCP 工具映射由[工具契约](<../../dsh/docs/spec/mcp-tools.md>)定义。Pico 帧、编号与硬件原语继续遵守[AT1](<pico-protocol.md>)。

## 地址、认证与会话

服务使用发现信息中的环回 HTTP 地址，HTTP API 前缀为 /v1，WebSocket 地址为同一端口的 /v1/events。地址和进程校验遵守[服务发现](<service-discovery.md>)。

HTTP 与 WebSocket 握手均通过 `Authorization: Bearer <token>` 认证。令牌不放进 URL、查询参数、任务记录或诊断日志。服务根据当前凭据确定用途，并在写操作受理时复核。

客户端可在 X-AT-Session-Id 中提供本次接入的 UUID，用于关联 HTTP 和事件连接。缺省时服务为本次连接分配会话标识。会话标识仅用于关联，不授予权限，不参与去重。

认证后的查询、快照和操作结果提供 service_instance_id。`GET /service` 的 capabilities.supported_actions 列出本实例已装配的动作类型，值取自计划的 action 枚举，数组元素唯一。可写实例按动作顺序受理其支持的合法组合，涉及设备或视觉的动作还要满足当次准备条件。只读实例返回空动作列表并将 task_submit 置为 false。

裸板诊断实例返回 device_mode=pico_diagnostic、device_ready=false 和 hardware_verified=false。pico_diagnostic 为本次通信的证据，包含 communication_generation、firmware_version、last_request_id 和 observed_at；建立通信前及失联后返回 null。调用方通过通信代次区分同一服务实例中的重连。启动方式见[裸板诊断服务](../../shared-service/docs/spec/windows-platform.md#裸板诊断服务)。

## 标识与版本

客户端 request_id 使用 UUID 文本，服务规范化为小写。服务生成的实例、任务、请求和事件流标识使用随机 UUID。Pico 连续整数编号使用独立字段，不能用裸设备编号替代任务或请求标识。

| 字段 | 规则 |
|---|---|
| service_instance_id | 绑定当前服务进程；所有业务写请求必填 |
| request_id | 调用方的一次写操作；HTTP 和 WS 共用去重范围 |
| task_id | 一次实验任务；单任务查询和管理必填 |
| expected_task_version | 任务管理写请求的预期版本 |
| expected_plan_revision | 预算修订的预期计划版本 |
| task_version | 管理状态版本，创建时为 1 |
| plan_revision | 有效计划版本，初始为 1 |
| progress_seq | 任务普通进度序号，初始为 0 |
| stream_id | 本次 WS 连接，重连后更新 |
| event_seq | 当前事件流内的连续序号，快照为 0 |

整数版本与序号必须保持精确。开始执行、生命周期转换、预算修订和待处理条件变化增加 task_version。普通节点与成员进度提交增加 progress_seq；普通进度不单独增加管理版本。一次提交同时改变两类信息时分别更新。

预算修订增加 plan_revision，同时增加 task_version。暂停、取消与恢复保持原计划修订。版本检查与状态提交由同一次串行判定完成。

## 通用请求与响应

HTTP 业务写请求的 JSON 对象包含 request_id、service_instance_id，以及该操作的业务字段。任务管理另含 expected_task_version。完整预算和视觉会话字段由对应规格定义。

只读查询无需写请求标识。预览只解析并校验计划，不登记写请求，不创建执行任务。

成功响应包含 service_instance_id 和 data。业务写响应还包含 request_id。失败响应以 error 替代 data。error 至少包含 code、message 和 details；details 中的字段错误包含 path、code、message，可关联 action_index。

人工核对字段与设备版本遵守[核对契约](<reconciliation.md>)。device_state_version 在影响设备依赖或信任依据的状态提交时增加，单纯查询不增加该版本。

任务和设备执行状态使用各自字段。HTTP 成功响应只表示本次接口处理完成。受理回执中的 accepted 不代表设备已经开始或任务已经成功。

写操作通过权限、实例、去重和前置条件检查后登记请求。受理回执提供请求状态及关联 task_id 或设备操作标识。设备发送、执行结果和任务推进继续按持久化契约提交。

只读与预览成功返回 HTTP 200，业务写入成功受理返回 202。写请求响应包含 request_registered：未登记的拒绝为 false，已登记为 true。登记后的失败或未知结果仍保留记录。

请求查询先查当前实例的登记，再按原用途和请求号查询本运行目录的任务受理凭据。查到已刷盘的任务受理记录时，HTTP 外层为当前实例，data.service_instance_id 和 data.task_id 分别为原受理实例和原任务。原实例已受理的请求号再次用于新实例的任务提交时返回 REQUEST_CONFLICT。查询未找到只能说明缺少可确认的记录。结果未知的客户端保留原请求号和原实例；跨实例且无受理凭据时保留待核对状态。

## HTTP 路由

以下均相对于 /v1。查询采用权限矩阵中的用途投影，配置和日志返回脱敏内容。

| 方法和路径 | 用途 |
|---|---|
| GET /service | 当前实例、服务状态、用途能力及设备就绪摘要 |
| POST /service/shutdown | management 用途请求服务退出，前置条件见下文 |
| GET /layout | 分页读取当前有效布局或指定任务的固定布局 |
| GET /devices | 读取已发布的设备状态、资源、参考、状态版本和锁定状态 |
| GET /reconciliations | 分页核对单列表，默认 open |
| GET /reconciliations/{reconciliation_id} | 核对项、依据、版本与缺失项 |
| POST /reconciliations/{reconciliation_id}/observations | 保存一组现场核对结果，全部满足后完成案例 |
| GET /config | 当前脱敏配置及生效版本 |
| GET /diagnostics | view=records 返回有界记录，view=metrics 返回有界计数及耗时直方图；默认 records |
| POST /plans/preview | 校验对象计划并预览动作与预算，不创建任务 |
| POST /plans/preflight | 按执行模式、预期执行用途、草稿修订与当前服务状态校验整份计划，返回校验时刻、实例及可处置条目 |
| POST /tasks | 校验并受理模拟或真实任务，返回请求及任务信息 |
| GET /tasks | 任务摘要列表，默认只列未结束任务 |
| GET /tasks/{task_id} | 明确标识的任务状态，可有界等待 |
| GET /tasks/{task_id}/plan | 固定计划及配置、布局、标定版本 |
| GET /tasks/{task_id}/units | 设备单元与成员记录，按顺序分页 |
| GET /tasks/{task_id}/logs | 关联任务记录，按顺序分页 |
| POST /tasks/{task_id}/pause | 请求在单元边界暂停 |
| POST /tasks/{task_id}/cancel | 阻止后续单元并进入取消流程 |
| POST /tasks/{task_id}/resume | 检查恢复资格后继续任务 |
| POST /tasks/{task_id}/budget-revisions | 声明现场液量并提交追加预算 |
| GET /requests/{purpose}/{request_id} | 按用途和原请求号查询登记结果或已持久化的任务受理凭据 |
| POST /device-commands | 提交获准的结构化原生命令 |
| GET /vision/context | 当前视觉协作摘要及必要布局、参数 |
| /lab-data/* | [数据契约](<lab-data.md#数据查询与写入接口>)定义的查询、编辑、导入及导出路由 |
| /vision/projects/*、/vision/models/*、/vision/capabilities | [项目资源](<vision-projects.md>)定义的配置、模型及策略查询 |
| /tasks/{task_id}/vision-results、/tasks/{task_id}/artifacts、/artifacts/{artifact_id}/content | [视觉结果与产物](<vision-projects.md#结构化结果与产物>)的获准查询 |
| POST /config/reload | 重载并校验配置，按生效规则应用 |
| POST /credentials/{purpose}/rotate | 生成并保存该用途的新凭据，撤销旧凭据 |
| POST /credentials/{purpose}/revoke | 撤销该用途凭据 |

### 计划预览与任务提交

任务提交的业务字段为 move_list、initial_volumes_ml、mock 和 confirm。confirm 必须为 true，mock 默认 true；预览使用 /plans/preview。动作和液量约束见[计划契约](<plan-contract.md>)。HTTP 提交返回受理结果，同步等待由客户端在任务查询上完成。

任务列表支持 scope=active、terminal、all，缺省 active。支持按明确状态筛选，按创建顺序从新到旧返回。摘要包含标识、模式、状态、版本、时间、暂停原因与可查询的关联信息。

单任务查询必须提供 task_id。wait_timeout_ms 缺省 0，表示立即返回；大于 0 时等待至任务暂停、终态或指定上限。已处于暂停或终态时立即返回。服务只结束本次等待，任务生命周期保持原规则。

分页使用 limit 和 cursor。游标关联实例、权限视图、筛选条件与顺序位置。游标不匹配时拒绝，客户端重新读取。资源上限由配置规格确定，列表和日志不能隐式全量返回。任务日志从已刷盘边界分页读取关联事件元数据，具体规则见[任务日志查询](<../../shared-service/docs/spec/persistence-and-recovery.md>)。

`GET /layout` 向 MCP 和管理用途开放。省略 `task_id` 时读取当前执行模式的有效快照，提供 `task_id` 时读取已发布任务的固定快照。每页返回布局版本、XY 坐标单位、来源网格、适用的试管架定位、固定来源绑定，以及按快照顺序分页的来源、目标管、相机位和废液位。`limit` 限制四类条目的合计数量，缺省值和上限取运行配置。`next_cursor` 为 `null` 表示读完。游标绑定服务实例、用途及凭据版本、查询范围和快照哈希。现场数据编辑所用布局见[现场布局查询](lab-data.md#现场布局查询)。

`GET /config` 向管理与 MCP 用途返回实例已装载的配置。`config_revision` 从 1 开始，在当前实例内标识已生效配置。响应包含格式版本、模拟设备标识、波特率、设备资源及标定、动作、超时、容量上限、保留策略和访问开关。串口身份、视觉程序、工作目录、模型目录、视频编码器及工作簿编辑器仅公开是否已配置，路径、启动参数和凭据留在本机。实例尚未装载有效配置时返回 `STORAGE_UNAVAILABLE`。管理 CLI 使用 `config get`，MCP 使用 `get_lab_diagnostics` 的 `config` 分区。

`POST /config/reload` 由管理用途提交 `request_id`、`service_instance_id` 和 `expected_config_revision`，管理 CLI 对应 `config reload --service-instance-id <uuid> --expected-config-revision <n>`，可指定 `--request-id`。服务先查重，再核对实例内生效版本并校验磁盘上的完整候选配置。校验或生效条件失败时保留原配置，返回未登记的拒绝。成功回执包含 `config_revision` 和 `changed`。相同内容保持版本，有效变更递增一版。相同请求重试返回原回执。[重载范围与生效边界](<../../shared-service/docs/spec/runtime-and-discovery.md#配置生效>)

`GET /devices` 向 MCP 和管理用途返回 `devices` 数组。每项包含已发布的设备状态与 `locked` 标记。设备状态包含参考、位置、停止依据、资源和设备状态版本。设备有未解决影响或关联任务锁定时，`locked` 为 `true`。只读恢复完成后开放查询。

设备原生命令使用结构化类型、原始速度和整数脉冲等设备字段，服务管理传输协议编号与串口。原语集合及允许状态由 AT1 和后续操作允许矩阵规定。原生业务参数不由服务解释成 C# 流速适配接口。

管理用途调用 `POST /credentials/{purpose}/rotate` 或 `revoke`，提交公共写字段和正整数 `expected_credential_version`。服务串行核对目标用途的当前版本，版本冲突在登记前返回 409 和当前版本。同一请求标识及相同操作、用途、预期版本复用原回执。轮换生成新令牌并启用该用途，撤销清空令牌并将该用途标为 revoked；每次成功更新递增一个版本。请求结果仅含 `purpose`、`credential_version` 和 `status`。管理 CLI 使用 `credentials rotate` 或 `credentials revoke`，指定 `--purpose`、`--expected-credential-version` 与 `--service-instance-id`，可传 `--request-id`。轮换管理用途自身时，后续请求使用新凭据。凭据的初始化与保存见[服务配置](<../../shared-service/docs/spec/runtime-and-discovery.md>)。

POST /service/shutdown 只允许 management 用途，输入包含公共业务写字段与退出原因 reason。受理要求以下对象均不存在：

- 未结束任务。
- 在途设备操作。
- 未解决设备影响。
- 待结算业务写入。

检查通过后，服务在同一协调边界关闭新业务受理，再返回退出已受理。检查失败时返回冲突与阻塞对象。退出请求不取消或中断任务。

退出受理和进程已结束分别表达。调用方等待本实例关闭并释放独占权，超时后查询或报告结果，不强制终止持锁进程。退出流程见[运行目录](<../../shared-service/docs/spec/runtime-and-discovery.md>)。

## 任务与请求的查询内容

任务状态至少包含 task_id、mock、status、task_version、plan_revision、progress_seq、动作位置、当前阶段、暂停原因、预算摘要、在途单元和本用途允许的操作。原计划、完整单元与日志通过明确详情入口查询。

`allowed_operations` 披露当前用途可发起的 `pause`、`resume`、`cancel`、`revise_budget` 或 `reconcile`。服务在快照上检查现有控制边界、任务管理权限与写入条件。滴定恢复或预算修订仍需要相应请求字段与前置条件。核对单关联任务按核对写入权限返回 `reconcile`。查询只读，受理时仍按请求提供的版本、参数和最新状态检查。当前待处理事项属于任务快照。事件断线或等待超时不会清除事项，也不表示已经授权。

请求状态区分 accepted、running、succeeded、failed 和 unknown。accepted 表示受理，running 表示处理尚未结束，其他三项为已确定成功、已确定失败和结果未知。返回关联任务或设备操作及当前可查询结果。

同一任务可以关联多个请求。任务暂停、取消请求和设备 HALT 的结果分别保存。查询结果不把取消受理解释为物理停止。

MCP 与管理用途可查询各用途的脱敏请求状态。视觉用途只能查询 vision 范围的请求。查询不改变执行状态。

## WebSocket 通道

WS 用于状态订阅和视觉双向业务。任务提交、整任务管理和配置管理走 HTTP。视觉端用 WS 提交有限体积、受控急刹和协作结论，独立原生命令入口继续保留。所有写请求共用认证、去重与调度。

视觉 WS 请求包含 type=request、request_id、service_instance_id、operation 和业务 payload。受管滴定操作由[视觉契约](<vision-collaboration.md>)定义。device_command 保留与 HTTP 相同的原生语义，去重比较不因传输方式改变。

服务先给出 receipt，表达受理或拒绝。已受理但尚未结束的操作随后提供 result，当前结果也可通过 HTTP 请求查询取得。响应丢失时不自动生成新标识重投。

服务输出帧包含 type、service_instance_id、stream_id、event_seq 和该类型的数据。输出类型为 snapshot、event、receipt、result、error、heartbeat。每条应用层输出依次增加 event_seq，角色过滤后才编号。

连接建立后，服务先发送 event_seq=0 的权限范围快照，再发送边界后的输出。快照与订阅边界一致，不补发旧连接历史。服务为每个连接生成新 stream_id。

客户端检测到流标识、实例或连续序号不符合预期时停止拼接视图，并重新取得快照。队列溢出或无法保证顺序时关闭连接，不能静默跳过输出。已登记请求仍按其记录查询。

连接维护消息不产生实验业务写入。视觉就绪、协作心跳、会话关联、结果上报和失联处理由视觉规格定义。

## 视觉调速边界

C# 适配器把流速与时长转换为有限体积请求，服务按标定转换为脉冲。普通速度更新作用于下一段，显式停止和自然终点可请求受控急刹。确认已执行量后结束旧段，C# 用最新判断生成新段。

视觉业务、自动补取、确认量与停止规则见[视觉协作](<vision-collaboration.md>)。独立体积泵运行与接口映射见[C# 泵兼容](<csharp-pump-compatibility.md>)。WS 只减少传输开销，实际响应还受串口、控制板、登记与持久化耗时约束。

## 用途投影

路由与事件使用[用途权限矩阵](<client-access.md>)。视觉端通过 /vision/context 取得协作摘要，通用任务列表、完整计划和历史详情不开放。各连接快照、后续事件与详情查询使用一致的权限投影。

## 错误结构与分类

| HTTP 状态 | 代码示例 | 含义 |
|---|---|---|
| 400 | INVALID_JSON、INVALID_REQUEST | 消息编码或基础结构无效 |
| 401 | AUTH_REQUIRED、AUTH_INVALID | 缺少或失效凭据 |
| 403 | PERMISSION_DENIED | 用途没有操作或读取权限 |
| 404 | TASK_NOT_FOUND、REQUEST_NOT_FOUND | 当前查询范围内没有对应记录 |
| 409 | INSTANCE_MISMATCH | 写请求关联旧实例 |
| 409 | REQUEST_CONFLICT | 同用途和请求标识对应不同业务内容 |
| 409 | TASK_VERSION_CONFLICT、PLAN_REVISION_CONFLICT | 预期版本不匹配 |
| 409 | EXPERIMENT_BUSY、TASK_STATE_CONFLICT | 实验执行槽位或任务状态不允许 |
| 409 | PRECONDITION_FAILED、UNKNOWN_STATE_LOCKED | 当前依赖或已知性不满足 |
| 422 | VALIDATION_FAILED | 动作、数值、布局、容量或字段校验失败 |
| 429 | RESOURCE_LIMIT | 去重、队列或消息资源达到上限 |
| 503 | DEVICE_NOT_READY、PERSISTENCE_UNAVAILABLE | 当前设备或持久化不可用 |
| 500 | INTERNAL_ERROR | 未预期的服务错误，返回关联诊断信息 |

WS 使用相同业务错误代码，错误附原 request_id；请求标识本身无效时返回消息错误。HTTP 状态对应传输分类，具体原因放在 code 与 details。

冲突响应在权限范围内提供当前实例、版本或占用任务摘要。客户端不能自动替换实例或预期版本重试。已受理操作的执行失败属于可查询结果，不把其失败状态伪装成接口未受理。

## 后续规格与验收

视觉会话、业务 payload 和预算修订使用[视觉契约](<vision-collaboration.md>)。人工核对见[核对契约](<reconciliation.md>)。配置与资源上限见[服务配置](<../../shared-service/docs/spec/runtime-and-discovery.md>)。受控急刹和硬件期限的 AT1 字段继续细化。

客户端验收覆盖：

- 各用途直接调用未获准路由、字段与 WS 操作时被拒绝。
- MCP 跨会话管理任务，视觉投影不包含历史或完整计划。
- HTTP 与 WS 原生操作共享去重记录，不能因换通道重复执行。
- 普通进度不使管理版本持续失效，自动暂停与终态仍更新版本。
- WS 先快照后连续输出，重连不回放，溢出要求重连。
- 凭据轮换立即限制旧连接，诊断和请求结果中没有令牌。
- 任务查询等待到暂停、终态或上限返回，超时不取消任务。

## 已清理任务的查询

详情保留期结束且已完成持久化清理的任务，任务查询返回 `task_id`、终态 `status`、`finished_at` 与 `pruned=true`。该任务的日志查询返回带相同标记的空页。仍在保留期内的任务沿用完整视图和日志分页。
