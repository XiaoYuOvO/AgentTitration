# M1 类型、端口与状态映射

## 范围与模块归属

M1 使用模拟设备，复用正式计划、任务和持久化规则。验收范围见[实施计划](<../../../docs/spec/implementation-plan.md>)。本规格补齐共享服务的工程字段，业务含义继续由引用的契约维护。

公共 JSON Schema 与传输类型放在 `contracts/src/`。设备、存储、时钟、文件发布和应用服务接口放在 `shared-service/src/ports/`。公共类型由 A0 维护，模块通过类型导入使用。领域规则不依赖适配器或框架。

## Schema 与数值映射

公共对象采用 TypeBox，类型由 Schema 推导。对象关闭额外字段。Ajv 关闭类型转换、字段删除与自动缺省值。结构校验通过后，应用层填入已规定的缺省值，并执行领域校验。闭合类别、阶段子集和判别关联遵守[TypeScript 领域模型](<../../../docs/spec/typescript-domain-model.md>)。

| 对象 | 映射 |
|---|---|
| 计划 | `move_list` 为 9 类动作的判别联合，判别字段为 `action` |
| 来源 | 严格对象 `x、y、depth_z`，保留旧逻辑 Z 单位 |
| 液量声明 | 规范非负管号文本到 JSON 数字的映射 |
| 外部版本 | JSON 安全正整数；初始为 1 |
| 进度序号 | JSON 安全非负整数；初始为 0 |
| 精确比例 | `numerator、denominator` 为规范十进制整数字符串；分母为正 |
| 已知物理量 | `knowledge、value、basis、evidence_ids、device_state_version` |
| 未知物理量 | `knowledge=unknown、value=null`，另存原因和旧候选值 |

计划字段和缺省值遵守[计划输入](<../../../docs/spec/plan-contract.md>)。外部输入继续使用数字；内部 BigInt 仅用于精确运算。序列化使用规范字符串。输入纳升、分份、容量和预算算法见[数值契约](<../../../docs/spec/numeric-contract.md>)。

版本达到上限时关闭对应修改入口并报告资源耗尽。编号耗尽规则与业务版本分别处理。

## 动作进度

`ActionProgress` 是带 `schema_version=1` 和 `action` 判别字段的 JSON 联合。全部动作保存以下共同字段。

| 字段 | 含义 |
|---|---|
| action_id、action_index | 任务内稳定动作身份和下标 |
| node_id | 当前节点 UUID；重试计算保持原身份 |
| stage | 该动作的闭合阶段枚举 |
| node_index | 已提交节点位置，非负安全整数 |
| dependency_versions | 本节点依赖的设备、资源、阀、液路和来源版本 |
| pending_unit_id | 已计划或在途单元，缺省为 null |
| completed | 动作是否已完成 |

dependency_versions 使用以下闭合字段。启动前尚无依赖时，可空字段为 null，资源映射与来源数组为空。

| 字段 | 类型与含义 |
|---|---|
| device_state_version | 正设备版本或 null |
| resource_versions | 按 X、Y、Z、SYRINGE、WATER、UV、CAMERA、RACK 保存正资源版本；无依赖的键省略 |
| platform_version、valve_version | 正平台、阀版本或 null |
| liquid_path_version | 正液路版本或 null |
| sources | 来源依赖数组；每项保存 source_id、batch_id、source_version、inventory_id、inventory_version |

来源项按 source_id/batch_id 唯一。batch_id 可为 null。source_version 是固定来源配置版本，inventory_id 与 inventory_version 指向实时库存实体。

各动作补充以下进度。阶段枚举与字段由同一联合类型维护。stage 为 done 时，completed 必须为 true；其余阶段为 false。启动的 required_resources 使用需准备参考的 8 类资源枚举。

| action 值 | 中文名称 | 阶段 | 专有进度 |
|---|---|---|---|
| start | 启动 | inspect、enable、reference、arm、done | required_resources、resource_index、board_index |
| add | 添加 | inspect、pre_clean、source、aspirate、target、dispense、post_clean、done | total_steps、delivered_steps、batch_index、batch_steps、clean_progress |
| dropwise | 滴加 | inspect、source、aspirate、target、dispense、interval、post_clean、done | total_steps、delivered_steps、portion_index、portion_steps、portion_delivered_steps、batch_index、deadline_at、clean_progress |
| titrate | 滴定 | inspect、source、aspirate、target、vision、refill、final_review、residue、post_clean、done | vision_session_id、dose_epoch、plan_revision、budget_nl、used_steps、reserved_steps、endpoint、refill_stage、clean_progress |
| clean | 清洗 | inspect、lift、waste、lower、intake_valve、aspirate、settle、dispense_valve、parallel_dispense、lift_after、done | strategy、cycle_index、cycle_count、waste_id、deadline_at |
| water | 加水 | inspect、source、aspirate、target、dispense、done | total_steps、delivered_steps、batch_index、batch_steps |
| uv | UV | inspect、pump、done | total_steps、confirmed_steps |
| shake | 振荡 | inspect、outward、dwell、return、done | cycle_index、cycle_count、deadline_at、可选 origin_steps |
| wait | 等待 | waiting、done | deadline_at |

振荡 origin_steps 为有符号原语步数或 null，保存检查时取得的固定起点；旧进度可省略，活动阶段须有起点才能派发，具体推进遵守[振荡预留与循环](<shake-transition.md>)。

精确步数使用规范整数字符串。截止时间为带时区的 RFC 3339 文本或 null。滴定 `endpoint` 为未结论、仍需加液或最终完成，并保存结论事件身份。`refill_stage` 使用显式机械子阶段。

添加、滴加、滴定和加水共享组合式取排液流程。`transfer_progress` 为 null 或显式子对象，保存以下字段。

| 字段 | 含义 |
|---|---|
| stage | lift、move、lower、valve、pump、lift_after、done |
| direction | aspirate 或 dispense |
| location | kind 为 source、target、waste；分别携带 source_id、tube_id、waste_id |
| selected_steps、confirmed_steps | 本批选定脉冲和已确认脉冲 |
| source_id、batch_id | 来源和批次，固定水源批次可为 null |
| calibration_id、calibration_version | 本批固定标定 |
| node_id、pending_unit_id | 子节点与在途单元身份 |

`clean_progress` 为 null 或清洗子对象。子对象保存 strategy、stage、cycle_index、cycle_count、waste_id、deadline_at、node_id、pending_unit_id。strategy 为 pre、post、standalone；stage 使用清洗动作阶段。清洗动作复用该形状并补充共同字段。三类清洗各有独立策略。组合遵守[动作行为](<action-behavior.md>)的用量和余液条件。

滴定额外保存 active_segment、refill_request、final_review 和 endpoint，缺省均为 null。调用方在建立本步进度时分配 vision_session_id UUID；[首次检查](<titration-inspection.md>)复核固定资源与预算后选择机械准备入口，[检查提交](<titration-inspection-commit.md>)原子发布启动、会话及检查结果。[首次目标准备](<titration-target-preparation.md>)的目标机械传输保存selected_steps=confirmed_steps=0，并保持预算零预留，具体加液量由后续视觉段受理决定。dose_epoch 为开放窗口 UUID；窗口关闭时为 null。已受理段保留原窗口 UUID，停止请求继续匹配该值。

| 对象 | 闭合字段 |
|---|---|
| active_segment | request_id、logical_operation_id、operation_id、unit_id、dose_epoch、reserved_steps、phase |
| refill_request | request_id、logical_operation_id、dose_epoch、phase |
| final_review | final_review_id、progress_seq、deadline_at、conclusion |
| endpoint | conclusion、event_id、vision_session_id、plan_revision、binding_id |

上述身份字段使用 UUID。active_segment.phase 为 reserved、inflight、stopping、settled、unresolved。refill_request.phase 为 refilling、ready、cancelled。补取请求尚未受理为段，不携带 operation_id 或 unit_id。refill_stage 可为 null，或 inspect、lift、source、lower_source、intake_valve、aspirate、lift_after、target、lower_target、dispense_valve、done。

final_review 的 deadline_at 为带时区的 RFC 3339 文本。conclusion 为 needs_more 或 completed，final_review 中尚无本轮结论时为 null。尚未提交有效最终结论时，endpoint 为 null。来源不足触发补取时，保存 refill_request 的处理身份；补取就绪后，由客户端在新窗口提交新请求。

`ActionCommand.next` 返回 device、parallel、wait、vision、done、pause 的判别联合。设备与并行描述保存 schema_version=1、kind 和 next_progress。设备字段为 unit_id、operation_id、node_id、plan_revision、command、dependency_versions 和 member_effects。

device 的 command 使用非 PAR 原生描述，member_effects 固定 1 项，下标为 0。parallel 的 command 为 PAR，member_effects 固定 2 项，下标依次为 0、1。成员描述继续保存业务来源，不从结果字段推造泵身份。

wait 保存 deadline_at，vision 保存固定项目引用、绑定和窗口上下文。done 保存完整动作结果；pause 保存原因、pause_id、锁定标记、处置事项和允许操作。准备仍通过显式 device 节点执行。所有分支携带可提交的下一进度，设备成功前不能提前采用该进度。

只读 ActionContext 是进程内应用类型，全部字段深只读。task、device 分别使用 SimulationTaskEntity、SimulationDeviceEntity；inventories 使用 SimulationInventoryEntity 数组。固定计划与快照从 task.value 取得。now_ms 为调用方提供的 Unix 毫秒；facts 为本节点已刷盘事实数组，每项保存 event_id、FactIdentity 的全部字段和 DeviceObservation。可选 execution_identity 保存调用方预分配的 unit_id、operation_id、pause_id。UV 在本次 inspect、pump 与完成提交期间沿用该身份。等待动作不要求该字段。上下文不提供设备、文件或网络句柄。执行器校验实体身份、版本与事实关联后建立上下文，再统一提交进度。

ActionCommand<A> 使用 ActionType 成员泛型关联动作与进度。initialProgress 接收已验证的固定数据与动作身份，返回 ActionProgressOf<A>。next 的执行前提经私有构造的阶段上下文建立；内部方法直接使用已解析身份、资源和事实，返回 NonVisualDecision。公开适配入口负责将原始 ActionContext 转为阶段上下文。具体边界见[领域对象与执行上下文](<domain-objects-and-contexts.md>)。视觉决策在对应 DTO 发布后扩展。

ActionIdentity 保存 action_id、action_index、node_id，由调用方预先分配。滴定身份还需 vision_session_id，其他动作不要求该字段。动作类不分配随机身份，也不在实例中保存执行进度。

WaitAction 继承 ActionCommand<ActionType.Wait>。initialProgress 使用传入身份，node_index=0、stage=waiting、completed=false、deadline_at=null、pending_unit_id=null；依赖版本为空初值。next 复用已发布的 decideWait，当前时间取 context.now_ms。等待决策仍由执行器提交后生效。

UvAction 继承 ActionCommand<ActionType.Uv>。initialProgress 使用固定 UV 标定量化 volume_ml，保存绝对 total_steps。初值为 inspect、confirmed_steps=0、node_index=0，依赖为空。next 要求 execution_identity 与原动作身份对应。

inspect 检查运行任务及固定 UV 绑定。预算须匹配动作、请求量和标定，已用与预留均为 0。实时入口库存须匹配来源和批次，精确可用量须覆盖名义输送量。设备要求 SYNCED、已知运动许可与 IDLE，无未决影响。UV 要求可信参考、位置、停止状态、资源版本与能力。方向、速度、行程和期限取固定资源配置。首片使用单个 PMOVE；超过单段上限或行程时返回前置暂停。

设备决策使用注入的 unit_id、operation_id 和原 node_id。依赖保存设备、UV 资源和入口库存版本。UV 不依赖平台、阀或主液路。成员为 task/transfer，关联 UV 来源、批次和固定标定。destination.kind=fixed，source_id 指定固定 UV 液路绑定；该字段不表示实验目标管。liquid_path_effect=preserve。成功候选为 pump，confirmed_steps=total_steps，node_index 加 1，保留原 node_id。

统一执行器先提交预算与库存预留，再派发描述。匹配原操作的已刷盘成功终态及完整确认量，才允许统一结算采用成功候选。纯结算可在内部依次计算 pump 与 done，并在同一提交发布最终状态。内部候选不提前对查询可见。当前等待执行器保持原范围。pump 阶段重新核对同一操作的已刷盘 PMOVE 事实，完成后返回 done。result.evidence_ids 使用事实 event_id。缺失事实或非法进度返回 UvActionError，code 为 INVALID_FACT 或 INVALID_PROGRESS。明确失败和未知分别返回锁定的 device_failure、device_unknown 暂停。缺少就绪条件返回 device_not_ready；其他业务前置失败使用已有暂停原因。

ActionRegistry 构造时接收静态只读动作表，按声明支持集合检查完整性。缺省表包含 WaitAction 和 UvAction。当前构造参数要求两项均完整提供，构造后复制并冻结实例表。运行期间不提供 register。

未支持动作的 resolve 抛出 ActionRegistryError，code=UNREGISTERED_ACTION。resolve<A> 保留动作、参数与进度关联。本地任务转换仅解析和执行 WaitAction。服务按显式支持集合装配全等待、单 UV 及[单加水驱动](<service-water.md>)。实例查询不推进任务，也不补用其他动作。

非视觉决策先发布 device、parallel、wait、done、pause 联合。每个分支保存 schema_version=1、kind 和 next_progress。wait 的 deadline_at 必须为 RFC 3339 文本。done 的 result 保存 schema_version、completed_at、完成进度 progress 和唯一 evidence_ids；next_progress 与 result.progress 必须同值。完成进度只接受 stage=done、completed=true。pause 保存下述暂停对象。视觉分支在固定项目与窗口 DTO 发布后接入。

等待截止时间使用纯领域规则计算。输入为已校验的等待动作、WaitProgress 与当前 Unix 毫秒。首次 deadline_at=null 时，以 secondsToMs 精确换算并加到当前时间，输出 wait。等待时保持节点身份与 node_index。后续计算使用已保存的截止时间；暂停后不重新起算。

到达截止时间时，等待规则输出 done，node_index 加 1。result.progress 与 next_progress 同值，completed_at 为当前时间，evidence_ids 为空。执行器提交进度后再推进任务；等待规则不自行 sleep。

已完成或 pending_unit_id 非空的等待进度返回 INVALID_PROGRESS。无法解析的截止时间或非法当前时间返回 INVALID_TIME。节点位置或截止时间耗尽返回 RESOURCE_EXHAUSTED；时间须能表达为 RFC 3339 的 0000–9999 年。错误由本模块 WaitDecisionError 携带 code；动作秒数继续使用数值规则校验。

暂停对象保存 pause_id、reason、action_id、locked、required_items、allowed_operations、reconciliation_id。reason 使用 manual_pause、budget_exhausted、vision_unavailable、vision_timeout、device_not_ready、device_failure、device_unknown、storage_unavailable、source_unavailable、capacity_exceeded、precondition_failed、configuration_changed。

required_items 使用以下闭合变体，表示所需处置，不替代已提交观测。

| kind | 附加字段 |
|---|---|
| budget_revision | action_id、plan_revision |
| vision_ready | vision_session_id |
| reconciliation | reconciliation_id、item_ids |
| device_ready | 无 |
| storage_verification | 无 |

allowed_operations 使用 resume、cancel、revise_budget、reconcile 的唯一子集。locked=true 时只允许 cancel、reconcile。未锁定且 reason=budget_exhausted 时只允许 cancel、revise_budget。其他未锁定暂停可使用完整子集。客户端用途投影可以继续减少操作，不扩大权限。任务状态使用[任务生命周期](<task-lifecycle.md#任务状态>)中的 9 个枚举。

member_effects 为业务影响描述，不改变 AT1 线字段。每项包含 member_index、origin、kind、source_id、batch_id、calibration_id、calibration_version、requested_steps、destination 和 liquid_path_effect。origin 为 task 或 external。kind 为 none、aspirate、dispense、transfer、valve、position、reference。

destination 为 none、syringe、target、waste、fixed 的判别对象。无流向目的地时使用仅含 kind=none 的对象。无适用来源或标定时用 null。liquid_path_effect 为 preserve、update、invalidate。

kind=none 表示无设备影响。来源、批次、标定身份及版本均为 null，requested_steps 为规范文本 0，destination 为 none，liquid_path_effect 为 preserve。其他 kind 的来源与计量条件由业务层校验。清洗 PAR 的 2 个成员分别绑定注射泵清洗液和 WATER 入口。

## 应用与外部端口

所有端口接收类型化数据。副作用通过装配注入，应用类不导入 Fastify、串口或 Win32。

| 端口 | 职责和边界 |
|---|---|
| `Clock` | 墙钟使用 Unix 毫秒；单调时间使用毫秒计算间隔；提供可取消等待 |
| `DevicePort` | 入队未编号描述，输出 registered、observe、terminal 和传输故障；只允许撤回未提交描述 |
| `AuthoritativeFactPort` | 保存 send_intent、protocol_registered、device_observation；返回刷盘结果 |
| `BusinessCommitPort` | 在同一串行边界验证实体版本、结算身份并写入业务事件 |
| `RecoveryPort` | 校验已发布入口，重建 M1 实体，保存中断与核对结果，报告 verified 或 read_only |
| `AtomicFilePort` | 独占创建、完整追加、同步、同卷发布和重读验证 |
| `RuntimeOwnershipPort` | 获取实际目录身份与独占句柄，释放时核对持有身份 |
| `ProcessPort` | 用绝对运行时与入口、参数数组及独立诊断目标启动脱离进程 |
| `RequestAdmissionPort` | 在应用协调边界完成规范内容比较、新请求占位和处理记录维护 |
| `VisionPort` | 发布固定项目上下文、窗口和计量结果，接收有类型的绑定、段和结论 |
| `ServiceApplicationPort` | 提供计划预览、受理、任务管理、查询、核对和视觉业务；HTTP/MCP 不重复领域规则 |

应用协调器串行业务判定。存储写入器串行全部权威记录及维护发布。公共接口不得拆开版本检查与提交。`ServiceApplicationPort` 的操作映射使用同一请求和响应类型；权限主体由服务层传入，应用层复核业务权限和前置条件。

`Principal` 保存 purpose、session_id、credential_version，不含令牌。凭据重载逐用途检查版本；版本不得回退。token 或 status 改变时，新 credential_version 必须大于旧值。同版本仅能保留原 token 和 status，避免已认证连接在轮换后继续通过身份复核。

`ServiceApplicationPort.query` 与 `submit` 按 OperationMap 关联输入输出。公开数据使用严格 Schema。Page 保存 items、next_cursor；ServiceSnapshot 分开表达实例、目录身份、存储验证、设备就绪和本用途能力。

请求登记由 RequestAdmission 提供，注入应用协调器。应用协调器与任务结果处理共用一个串行边界。服务层先验证当前凭据、用途、实例及静态输入，再调用 submit。submit 在串行边界调用 RequestAdmissionPort：同内容重复返回原记录；新请求才检查动态条件、建立占位并启动处理。HTTP 层不得先查表再单独执行。登记状态、处理状态和任务状态分别保存，跨进程不恢复请求表。

### 等待与单 UV 的服务应用

当前 ServiceApplicationPort 只开放 task.submit、plan.preview、task.get 和 request.get。OperationMap 分别关联各操作的输入和输出。submit 接收 RequestContext，query 接收 Principal。端口返回 AdmissionResult 或 QueryResult。

TaskSubmitInput 沿用 move_list、initial_volumes_ml、mock、confirm。confirm 必须为 true，mock 缺省为 true。默认支持全等待计划或恰好 1 个 UV。显式装配可执行以下单动作：

- [单加水](<service-water.md>)与[单添加](<service-add.md>)。
- [单振荡](<service-shake.md>)与[独立清洗](<service-clean.md>)。
- [单滴加](<service-dropwise.md>)，复用完整父驱动及可选后置清洗。
- [单启动](<service-start.md>)，复用当前已准备基线及ARM/Inspect父推进。

mock=false 和支持集合之外的计划返回明确拒绝。静态规范化补 initial_volumes_ml={}，并展开动作的既定缺省值。规范内容不包含会话、随机身份或当前快照。相同请求直接返回原记录，不重新取得配置、分配身份或检查设备。

新请求在同一串行边界检查存储、实验名额和动作能力，再捕获已验证的固定快照与资源。协调器一次分配任务、动作和受理提交身份。单 UV 另固定 node、unit、设备 operation、pause、reserve commit 和 settle commit。受理 operation 与设备 operation 独立。受理关联保存 purpose、session_id、request_id、task_id 和 accept operation_id。UV 可调用 reserveUvTask 预检，但不提交或发布预检候选。

RequestAdmission 登记后，execute 才占用实验名额并提交 task_accepted。只有匹配的刷盘回执和存储代次有效，且已读回任务，才返回受理成功。task.submit 请求的 succeeded 只表示任务创建已刷盘，result 保存固定 TaskAcceptedView。该视图保存 task_id、mock、accepted、初始版本和创建时间。HTTP 返回 202。任务执行继续异步，后续结论通过 task.get 查询；执行器不能改写已经终态的受理请求。

应用构造参数必须显式提供 initial_active_task_id。新初始化装配可传 null；已有日志由恢复结果提供，不能把空内存表当成已恢复。新任务在受理记录刷盘前后均保持名额。第二个实验返回 EXPERIMENT_BUSY 及占用 task_id，不排队等待名额。只有后台无错误返回且串行边界读到已提交终态才释放名额。后台失败或异常保留故障码及名额，即使任务已发布终态；任务查询继续投影真实持久状态及 execution_blocked，避免完成回执或发布核对失败被终态吞掉。

后台驱动在受理串行调用结束后启动，不能持有串行边界等待运动或计时。UV 执行器使用提交适配器：读取透传真实写入器，reserve、settle 的 commit 通过同一个 SerialCoordinator。受理提交已在串行边界内，直接调用原写入器，避免嵌套等待。驱动完成的名额处理也回到该边界。所有后台 Promise 均保存并处理拒绝，owner 可通过 drain 等待已启动处理结束。

等待驱动复用 LocalTaskRunner、WaitAction 和注入 Clock。每个动作的 node_id 稳定，每次新提交使用独立 commit_id 与 operation_id。驱动在边界外等待已保存期限，再推进任务。等待不要求 UV 已参考或 ARM。当前不开放暂停、取消、恢复和预算修订路由。

TaskView 投影已提交任务的身份、状态、版本、时间、动作位置、progress、pause、预算、inflight_unit 与 allowed_operations。当前 allowed_operations 为空。execution_blocked 保存本进程的驱动阻塞代码或 null，不伪造持久化 paused、failed 或 succeeded。内部驱动和阻塞表使用[有限错误联合](<error-code-boundaries.md#状态与映射>)，公共投影保留开放字符串。状态查询不推进动作，也不返回完整快照、资源包或令牌。

plan.preview 复用固定计划与资源分析，只读取已验证快照，不分配任务身份、写日志或派发设备。TaskView 与预览由 mcp、management 用途读取。request.get 返回原 RequestRecord，不能把其他操作结果强制转换成任务受理结果。mcp、management 可查询脱敏请求；vision 只可查询 vision 范围。每次查询和重复受理均复核当前凭据。

### HTTP 与 CLI 调用切片

Fastify 工厂接收已完成初始化的应用、凭据权限对象、实例与目录身份。工厂只监听 127.0.0.1，端口可为 0。当前提供 GET /v1/service、POST /v1/plans/preview、POST /v1/tasks、GET /v1/tasks/{task_id}、GET /v1/requests/{purpose}/{request_id}。工厂提供可组合服务入口。运行目录初始化遵守[配置与初始化契约](<configuration.md#初始化与-cli>)。发现发布、service run 与恢复启动由启动装配提供。

请求与响应使用公共闭合 Schema。POST /tasks 的业务字段直接位于请求对象，不嵌套 plan。普通消息上限为 1 MiB，关闭类型转换、自动缺省和字段删除。认证从 Bearer 和可选 X-AT-Session-Id 取得 Principal。认证失败返回固定错误，不回显令牌或框架异常。路由复用同一 ServiceApplicationPort，不另建请求表或实验名额。

响应顶层是 TObject，包含 service_instance_id，以及 data 或 error 中恰好一项。写响应另含可空 request_id 和 request_registered。有效请求的响应沿用小写 request_id；无法取得有效标识时返回 null。ApiError 保存 code、message 和 JSON details。通用 RequestRecord.result 保留原 JSON 结果，其他字段保持闭合。JSON 值共用固定标识 urn:agent-titration:json-value:v1，通过引用复用。共享校验器和 HTTP 装配各注册该定义一次；生成的 Schema 集合包含该定义。成功受理为 202，读取与预览为 200；错误分类沿用[客户端 API](<../../../docs/spec/client-api.md#错误结构与分类>)。

ServiceSnapshot 分开保存 runtime_identity、startup_status、storage_status、storage_epoch、device_ready 和用途能力。device_mode 固定 simulated，hardware_verified 固定 false。可选 startup_blocked 使用 RuntimeStartupBlockReason 闭合枚举，保存只读启动原因。supported_plans 声明本实例显式装配的计划子集，受理服务使用完整静态驱动表。正常独立运行会话按[滴加装配](<runtime-dropwise-service.md>)发布七类能力。对应操作是否可调用由能力位决定，服务查询成功不表示设备就绪。独立进程遵守[启动装配](<runtime-directory.md#m1-独立启动>)，软件等待分支只装配 all_wait。

CLI 使用显式 --runtime 和 management 凭据，复用 readDiscovery 与 AuthenticatedHttpClient。目录预期身份由只读 Win32 查询取得，不尝试获取服务独占锁。每次调用仍核对发现文件、认证服务、目录和当前实例。令牌只在凭据适配内部读取，不接受命令行令牌值。写命令要求调用方提供原 service_instance_id，不能用新发现实例替换旧值。request_id 可省略，在首次发送前生成并保持；超时不重投。

首片 CLI 提供 service status、task preview、task submit、task status、request status。task submit 读取 UTF-8 JSON 计划文件，要求 --confirm，输出异步受理 JSON。提交缺少 --mock 时按模拟处理，明确真实模式则拒绝。task status 与 request status 只查询，不等待或推进；有界等待与 MCP 同步体验后续接入。每次命令只输出 1 个 JSON 结果，错误采用固定代码，不打印令牌或原始异常。入口为 node dist/shared-service/src/cli.js，发布 bin 后指向同一文件。

关键验证分别覆盖应用准入和真实外部调用。应用只新增 2 项功能：同请求一次受理与后台执行，跨用途的唯一名额及等待完成释放。HTTP 与 CLI 另用 2 项真实调用。第一项验证预览零副作用、模拟运动结算与执行期间查询。第二项验证认证、实例与重复请求门禁。每项功能最多 3 轮，首次验证计入。

## 文件、锁与进程接口

`RuntimePath` 为运行目录内的规范相对路径。平台适配解析后检查路径仍属于持锁目录。同目录发布前，规范相对父路径必须精确匹配。大小写折叠不能作为同目录判据。平台最终检查实际父目录身份。

字节偏移使用非负安全整数，超过范围报告资源耗尽。不透明 FileHandle 和 RuntimeLease 只在本进程有效。

| 方法 | 契约 |
|---|---|
| createExclusive(path) | 创建新文件，已存在时报错 |
| openExisting(path,mode) | mode 为 read 或 append，不创建或截断 |
| read(handle,{offset,max_bytes}) | 返回 bytes 和 eof，读取有界 |
| appendFull(handle,{expected_offset,bytes}) | 同句柄串行校验偏移并完整追加，返回 start_offset/end_offset |
| sync(handle)、close(handle) | 分别同步与释放句柄 |
| publishPrepared({source_path,target_path,mode}) | mode 为 create_only 或 replace_existing；返回 published、unchanged 或 uncertain |

A2 负责预发布文件同步、重读哈希与发布后引用验证。A4 实现 Windows 同卷字节发布。平台故障保存操作、阶段、稳定错误码、平台错误码及写入或发布结果确定性。内部固定产生点与开放汇总遵守[平台错误边界](<error-code-boundaries.md#平台与持久化>)。写入过任意字节时不能标为 not_started。

RuntimeDirectoryIdentity 保存 canonical_path、volume_id、directory_file_id，大整数身份采用文本。acquire 返回 owned、occupied、access_denied、not_found、unsupported_filesystem 或 platform_error。release 仅接受原 lease，返回 released、identity_mismatch 或 platform_error。首个执行后端验证本机 NTFS；其他文件系统保持未验证并报告 unsupported_filesystem。

ProcessPort.launchDetached 接受绝对 node_executable、service_entry、cwd、参数数组和 diagnostic_target，返回 pid 或 launch_error。启动不等于就绪，调用方通过发现与认证查询确认。设备互斥和串口身份在真实连接实现时接入，模拟虚拟串口验收不开放实机能力。

## 设备端口与发送边界

设备描述使用 AT1 操作为判别字段。`NativeParamsMap` 按[线协议](<../../../docs/spec/pico-protocol.md#操作与参数>)逐操作保存参数。SYNC 使用独立描述，不接受普通请求编号。

`DevicePort` 提供 `submit`、`withdraw`、`synchronize`、`snapshot`、`close`。提交返回稳定 ticket。ticket 的登记、终态及观测分开表达。A REGISTERED 不推进业务进度。传输故障区分 `not_submitted` 和 `possibly_submitted`。

发送边界区分 normal 与 restricted_stop。normal 通过注入的 `beforeSend` 保存完整意图并等待刷盘。回执携带存储门禁代次。发送前再次检查通信代次、存储门禁和 ticket 有效性。迟到回执不能启动已冻结的发送。

restricted_stop 使用当前 storage_epoch 的受限许可，只接受[存储故障停止白名单](<../../../docs/spec/at1-control.md#权威存储故障停止>)。该模式先保存有界未持久化证据，再通过同一发送器提交必要控制，不等待权威刷盘。ABORT 不属于该白名单。受限许可不使旧 normal 回执重新有效。

查询与控制继续共用连续编号，控制优先级见[命令模型](<command-model.md>)。

`NativeResultMap` 按原请求解析 R。REJECTED 没有操作附加数据。成员、组终态与停止控制分别保存。允许未知的数值从 `?` 映射为 null。RESULT 和控制目标保留嵌套类型。HALT 目标 0 映射为无普通目标，不生成请求 0 的执行结果。

参数集合、模拟上限和结果包装见[AT1 工程映射](<../../../docs/spec/at1-engineering.md>)。模拟 Pico 在字节传输对端独立运行，不通过直接返回成功绕过协议。

### AT1 单发送器装配

`createDevicePort({transport,registry,policy,now?,ack_timeout_ms?,sync_timeout_ms?,terminal_timeout_ms?})` 实现 DevicePort。registry 为显式装配的 NativeCommandRegistry。缺省帧上限为 4096 字节，活跃请求含队列最多 32 个。确认与同步期限分别为 250 ms、1000 ms，终态缺省期限为 61000 ms。

队列描述入队时深复制，选中发送时才计算编号。一个待确认槽等待 A，匹配 A 后推进确认编号并允许后续请求发送，已登记运动继续独立等待 R。HALT、ABORT 优先于未选中的普通描述。进入发送提交点后不可撤回；队列内撤回返回 not_submitted。A 或 R 可以先于 ByteTransport.write 的 Promise 结算，登记槽在提交字节前建立。

正常请求先取得有效 durable 回执，再复核当前 mode、storage_epoch、通信代次与原 ticket。拒绝或失效回执不提交字节、不消耗编号。restricted_stop 复用停止白名单。首片关闭尚无能力依据的 PROBE；DISARM 另要求已知系统快照及在途请求均无活动单元。受限意图先交 recordUnpersisted。ABORT 保持关闭。

SYNC 使用新 challenge，并由 decodeSyncResult(frame,challenge) 核对 R/0/OK、头与完整字段。成功才建立新本地代次并采用 last_received_id。同步先冻结旧请求，已提交请求返回 possibly_submitted，未提交返回 not_submitted。迟到事实只作原代次核对，不能重启旧 ticket。坏帧、确认超时、传输不确定与异常关闭均关闭发送，等待显式同步。端口不自动重发运动，也不自动产生保活动作。

观察回调保留原 operation_id、原通信代次、观察代次和编号。R 按原命令解码；STATE SYSTEM 成功后更新 snapshot.system，SYNC 不补造缺少字段的 SystemState。调用方仍须将观测刷盘后再推进业务。

`createNativeCommandRegistry()` 一次装配原生命令参数表，NativeCommandRegistry 复制并冻结该表。SYNC 通过独立描述编码。功能验证覆盖同步与有限 UV 运动、A/R 分离时的查询，以及刷盘未完成或代次改变时不发送。

### 独立模拟 Pico 字节对端

`createSimulatedByteTransport({worker_entry?,operation_delay_ms?})` 返回 ByteTransport。Node.js Worker 独立处理 AT1 字节流，使用既有帧编码、CRC 和命令解码。写入返回值在 Worker 收到字节后结算，字节回调可先于该结算到达。默认模拟运动为 100 ms。退出只关闭软件模拟线程，不连接物理串口。

模拟对端支持 SYNC、PING、[CAPS 能力页](<simulated-capabilities.md>)、STATE SYSTEM 与三个泵资源、[无活动 HALT](<idle-halt.md>)、RECOVER、REF、ARM、DISARM、ENABLE、PMOVE。其他有效命令先登记，再返回 UNSUPPORTED。普通编号连续，A 入队先于业务结果。SYNC 保留编号并撤销许可；泵运动检查参考、版本、方向和模拟行程，完成后才报告确认脉冲。运行中查询继续处理，第二个普通运动返回 BUSY。保活和操作期限采用 AT1 模拟配置。

对端以 simulated、hardware_verified=false 使用，不开放真实操作能力。软件模拟主路径验证真实 Worker 的同步、显式参考与许可、有限运动和结果解析。指定目标停止与其他原语按后续切片接入。

### 设备事实写入策略

JournalWriter 仅依赖文件 appendFull 与 sync。JournalWriterOptions.files 使用这两个方法的类型子集，允许绑定真实追加会话。权威代次切换使用 CreateOnlyPublicationPort 与[连续不可变发布记录](<publication-chain.md>)。AtomicFilePort 的完整替换能力不作为可写恢复的前提。

createDeviceJournalCodec 提供发送意图、登记与观测的闭合校验器。公共 M1DeviceObservationSchema 覆盖传输阶段、系统与资源状态。终态覆盖 PMOVE、MZ、MXY、RMOVE、VALVE、双泵 PAR、PING、CAPS、STATE、无活动 HALT、RECOVER、REF、ARM、DISARM、ENABLE，另接受原生命令的明确拒绝。RMOVE 采用[模拟 RACK 规格](<simulated-rack.md>)的有限单轴载荷，其 reason 沿用 ResultHead 的 AT1 扩展原因边界。M1DeviceObservationRecordSchema 复用共同事实身份与日志信封。未支持的观测拒绝写入。生成命令发布这两个 Schema。

JournalDevicePolicy 实现 DeviceSendPolicy。构造参数为 writer、service_instance_id 与可选 now。writer 使用 JournalWriter 的 recordFact 和 status。authorization 从当前写入器故障与 storage_epoch 生成许可。beforeSend 保存 send_intent，并补齐操作、通信代次和编号的 correlation。返回真实写入器结果。

recordRegistered(registered,correlation) 保存 protocol_registered，返回 WriteResult。recordObservation(evidence,correlation) 保存设备观测；成功返回 saved、receipt 和 SavedActionFact，失败返回对应拒绝或存储故障。事实身份包含原服务实例、原通信代次、观察代次和编号。fact_key 由原操作身份及观测内容摘要构成。重复相同内容沿用 fact_key，观察时间与独立 evidence_id 保留。SavedActionFact.event_id 使用刷盘回执的 event_id。

调用方先保存登记，再保存该操作的观测。该策略不包装物理 ticket，也不自动提交业务进度。缺少关联代次的观测保留为未持久化证据。写入拒绝或存储故障关闭策略的正常发送许可。只有保存成功的观测才能构造动作事实。

未持久化缓冲最多 128 项、总量最多 1 MiB。超限增加丢失条数，保留已有证据。status 与 unpersistedEvidence 提供故障、数量和独立证据副本。失效状态保持到实例结束。该缓冲不能作为已刷盘事实或解除业务锁定的依据。

关键验证使用真实文件 Worker 与独立模拟 Pico。首项覆盖有限 UV 及查询的意图、登记、观测和完整日志链。另一项在追加后注入同步失败，验证无普通字节发送、门禁代次失效和受限 PING。验证不代替业务预留、结算与权威恢复。

## 原子业务状态

存储实体使用 `entity_kind、entity_id、version、value` 信封。`version` 是存储实体版本，与任务的 `task_version、plan_revision、progress_seq` 分别维护。

M1 实体种类为 task、device、inventory、vision_project、vision_result、reconciliation。各实体的 value 使用闭合 Schema。未知必要实体或事件使恢复进入只读诊断。

| 实体 | value 的必需状态 |
|---|---|
| task | task_id、mock、status、task_version、plan_revision、progress_seq、固定快照、action_index、progress、pause、inflight_unit、预算、时间和取消意图 |
| device | device_state_version、连接模式、通信代次、运动许可、运动模式、资源状态、liquid_path、unresolved_effects 和能力验证状态 |
| inventory | source_id、batch_id、knowledge、精确 remaining/reserved、basis、evidence_ids 和 unresolved_effects |
| vision_project | project_id、project_version、内容、内容哈希和模型引用 |
| vision_result | 任务、动作、固定项目版本、终点结论、确认量和产物引用 |
| reconciliation | 案例与设备版本、关联任务和操作、required_items、observations、remaining_items、处置及解决状态 |

pause 保存 pause_id、reason、action_id、locked、required_items、allowed_operations 和关联案例。故障锁定属于 task，历史未知占用同时保存在 device 与受影响 inventory 的 unresolved_effects，使用相同 operation_id 关联。核对统一提交全部受影响实体。

M1 先发布 SimulationTask 与对应 task 存储信封，mock 固定为 true，snapshot 使用完整 SimulationSnapshot。真实任务模型在真实装配接入前单独发布。固定计划沿用 Plan 字段，但所有动作缺省字段均已填入，initial_volumes_ml 必填，可为空对象。

| 字段 | 类型与用途 |
|---|---|
| schema_version、task_id | 1 与任务 UUID |
| status、task_version、plan_revision、progress_seq | 生命周期与三类版本序号 |
| plan、snapshot | 已填缺省值的固定计划与模拟配置快照 |
| action_ids、action_index | 受理时分配的唯一动作 UUID 数组与当前下标；数组顺序对应 move_list |
| progress、pause | ActionProgress、暂停对象，均可为 null |
| inflight_unit | 未编号、发送或等待结果的设备/PAR 描述；无设备单元时为 null；事实阶段从对应记录重建 |
| budgets | 数组，每项保存 action_id、action_index、budget_nl、used_steps、reserved_steps、calibration_id、calibration_version；无加液额度的动作不生成预算项 |
| created_at、updated_at | 必填 RFC 3339 时间 |
| started_at、finished_at | RFC 3339 时间或 null |
| cancel_intent | 取消意图布尔值，取消请求来源由业务记录关联 |

预算使用规范整数文本；budget_nl 为正，脉冲为非负。动作身份、预算和进度位置必须对应固定计划，实体 ID 必须等于 task_id。状态转换和时间条件由串行执行器校验。动作完成结果保存在业务记录中，任务值不累积完整历史结果。

固定计划构造接收已通过结构校验的 Plan。构造时复制全部输入对象与数组，为添加、滴加、滴定补入 post_clean_count=0，为缺省 initial_volumes_ml 补入空对象。显式值保持不变。返回 FixedPlan 与输入没有共享可变引用。容量、来源、库存和权限继续由领域校验处理。

M1 的 SimulationInventory 使用 schema_version=1、mock=true 与独立模拟状态。库存实体 ID 等于 source_id；batch_id 可为 null。remaining 与 reserved 使用纳升为单位的非负精确比例，分子为规范非负整数文本，分母为规范正整数文本。Schema 检查词法与结构；约分、容量和预留不超过余额由领域规则检查。

| 库存字段 | 结构与含义 |
|---|---|
| knowledge | known 或 unknown |
| remaining | known 时为精确比例；unknown 时为 null |
| reserved | 当前权威预留比例；未知结果仍保留占用 |
| basis | known 时为 command_derived、board_reported、operator_declared、measured 或 simulation_declared；unknown 时为 null |
| evidence_ids | 当前依据的唯一事件 UUID 数组；known 至少 1 项 |
| device_state_version | 关联主机设备版本或 null；人工库存可独立于设备观测 |
| candidate | known 时为 null；unknown 时为旧余额候选对象或 null |
| unknown_reason | known 时为 null；unknown 时为 uninitialized、operation_unknown、source_changed、recovery_required、evidence_invalidated |
| unresolved_effects | 未处置 operation_id 的唯一 UUID 数组；known 时为空 |

候选对象保存 remaining、batch_id、basis、非空 evidence_ids 和可空 device_state_version。候选不作为当前可用余额；换批时保留原批次身份。详细未知影响从 operation_id 关联发送意图与核对记录。设备与库存实体使用同一 operation_id 保留和解除占用。

物理状态使用同一闭合已知性结构，basis 复用库存的依据枚举。simulation_declared 表示[新模拟会话的显式声明](<simulation-liquid-reset.md>)，当前用于虚拟空针筒；该声明保持库存原值。每项保存当前主机 device_state_version。known 分支的 value 为具体量，basis 必填，evidence_ids 为非空唯一 UUID 数组，candidate 和 unknown_reason 为 null。unknown 分支的 value 与 basis 为 null，evidence_ids 可为空；unknown_reason 为 uninitialized、operation_unknown、communication_lost、recovery_required、evidence_invalidated、source_changed。candidate 为 null 或旧 value、basis、非空 evidence_ids、原 device_state_version 的闭合对象。

资源状态保存可空的协议 resource_version，以及独立的 reference、position、board_position、stopped 物理状态。reference 的值为 NONE、HOME、MANUAL；UNKNOWN 使用外层 unknown 表达。位置值为 signed32 脉冲。counter_source 为 COMMAND、ENCODER、UNKNOWN，与板计数依据分开保留。stopped 的值为布尔，不以空闲模式代替停止事实。

SimulationDevice 保存 schema_version=1、mock=true、device_id、device_mode=simulated、hardware_verified=false、正主机 device_state_version、可空协议 protocol_state_version 与 platform_version、comm_state、可空 communication_generation、armed 物理状态和可空 mode。mode 使用 7 个 AT1 运动模式。resources 必须包含 8 类 ReferenceResource，capabilities 必须包含 12 类 CapabilityResource；每项能力为布尔物理状态。liquid_path 与唯一 operation_id 数组 unresolved_effects 分开保存。device 存储信封 ID 必须等于 device_id。

device.liquid_path 保存[液路字段](<liquid-path-state.md#状态字段与依赖>)，对象均关闭未知字段。

| 液路字段 | 工程结构 |
|---|---|
| version、knowledge | 正主机版本；known 或 unknown，汇总针筒内容与阀输出的已知性 |
| syringe_contents | 物理状态；value 保存 volume_nl 非负精确比例、可空 source_id 与 batch_id |
| valve | 可空协议 valve_version 与 output_us 物理状态；输出为非负安全整数 |
| last_source | null 或 source_id、可空 batch_id、layout_id、layout_version |
| last_completed_action | null 或 action、action_id、event_id |
| skip_basis | null 或下述来源/加水依据 |
| invalidated_by | null 或可空 operation_id、reason、event_id |
| evidence_ids | 唯一事件 UUID 数组 |

knowledge=known 要求针筒内容与阀输出均为 known；任一为 unknown 时汇总为 unknown。汇总为 unknown 仍保留另一项已知事实。skip_basis 保存 liquid_path_version 和非空唯一 evidence_ids；kind=same_source 时还保存 source_id、可空 batch_id 与 action，kind=water_completed 时 source_id/batch_id 为 null、action 固定为加水。invalidated_by.reason 为 operation_unknown、external_operation、source_changed、recovery_required、evidence_invalidated。

来源/批次与容量、参考范围、证据资格、跳过依据版本、通信代次及信封身份由应用层统一校验。正余量但来源未知时，结构可以保存该事实，动作不得据此复用余液。阀输出事实不标为机械阀位反馈。主机版本与协议版本分别维护。

业务提交端口输入携带 event_type、correlation、payload，以及 commit_id、input_event_ids、settlement_keys、changes。每项 change 包含实体种类、稳定 ID、预期存储版本和完整替换值。创建使用预期版本 0、新版本 1；更新的新版本为旧版本加 1。同一提交每个实体只出现一次。

落盘草稿保持 event_type、correlation、payload 三字段。记录 payload 合并业务 payload 与 commit_id、input_event_ids、settlement_keys、changes。记录壳与事实记录相同，全部业务字段参与记录哈希。业务 payload 必须为闭合对象；Schema 工厂拒绝业务字段与上述 4 个保留字段重名。恢复按同一映射还原提交。

本地任务首片发布以下闭合 Schema。3 类提交均只替换 1 个 task，input_event_ids 和 settlement_keys 为空。correlation 必须包含 task_id 和独立节点 operation_id，task_id 与 change 的实体身份一致。

| event_type | 业务 payload |
|---|---|
| task_accepted | operation=accept、phase=null、action_result=null、submitted_plan=原 Plan |
| task_control_committed | operation 为 advance、pause、resume 或 cancel；phase=null，action_result 可空 |
| effect_committed | operation=advance、phase=progress，action_result 可空 |

payload 中的 action_result 复用完整 ActionResult。跨动作推进保存原动作的完成结果。task_accepted 同时保存原 Plan 和替换值中的固定计划。固定计划、容量、来源与快照语义在受理前由领域层校验。

task_accepted 是本片唯一创建入口，使用 expected_version=0 且不能覆盖已有实体。task_control_committed 和 effect_committed 只更新已有任务，expected_version 至少为 1。受理记录的替换实体中，存储 version、task_version 和 plan_revision 均为 1。任务状态为 accepted，action_index 和 progress_seq 为 0。progress、pause、inflight_unit、started_at 和 finished_at 均为空，cancel_intent 为 false。初始预算的 used_steps 和 reserved_steps 均为 0。其他字段复用完整 SimulationTaskEntity。

上述 Schema 校验结构与受理初值。实体身份、动作及预算引用、存储版本增量和提交去重由写入器校验。模拟初始化与单 UV 设备结算按下述闭合分支接入。恢复事件使用[恢复提交契约](<recovery-state.md#恢复记录与业务提交>)。当前设备更新使用[新鲜设备状态提交](<device-state-commit.md>)，只更新有本次事实支持的已有设备。视觉事件等待对应 Schema。

### 模拟实体初始化与设备提交

SimulationBusinessEntity 是 task、device、inventory 联合。SimulationBusinessCommit 与记录联合保留原任务分支，新增 simulation_initialized 和 reserve、settle。JournalWriter 增加 enable_simulation_commits，缺省关闭。新旧业务开关均只在 initial_offset=0、last_durable_boundary=null 时启用。旧本地任务模式保持原范围。

simulation_initialized 仅创建 1 个 device 和非空 inventory 集合。changes 的 expected_version 为 0，replacement.version 为 1。payload 保存 operation=initialize、mock=true、initialization_evidence_id 与完整 snapshot。correlation 要求独立 operation_id。input_event_ids、settlement_keys 为空。声明 UUID 由该记录拥有，初始 operator_declared 库存引用该值。声明不作为板反馈或实测依据。设备已知值须引用该声明或本写入器已刷盘事实；其他值保持 unknown。该初始化只创建一次，不能覆盖已有设备或库存。

设备 effect_committed 使用 operation=advance、phase=reserve 或 settle、可空 action_result。correlation 要求 task_id、action_id、unit_id、operation_id。单 UV 的 changes 依次保存 task、device、inventory，均更新已有实体。reserve 的事实输入为空，settle 至少引用 1 项已刷盘终态。首片结算键统一为 operation_id/0/phase，0 为单成员下标。singleMemberSettlementKey 构造该文本。

统一状态表按 entity_kind 与 entity_id 索引。prepare 先检查同 commit_id 的内容，再检查结算键、事实关联和全部版本。不同提交复用已生效结算键时整条拒绝。创建仅由任务受理或模拟初始化完成。写入同步成功后，一次切换实体、提交与结算索引。readTask、readDevice、readInventory 均返回独立副本。

recordFact 仍只接受 3 类设备事实。新增 M1FactDraftSchema 提供闭合草稿校验。写入器仅在追加与同步成功后登记事实索引。索引保存实际事件、回执与原业务关联。settle 必须匹配当前在途单元、已提交 reserve 和原 send_intent。输入事实须匹配原服务实例、通信代次、Pico 编号与 operation_id。事实可以多次引用，结算键控制业务只生效一次。失败同步的完整行不能进入事实索引。

createSimulationJournalCodec 装配全部当前事实与业务记录。createDeviceJournalCodec 保持只装配事实。初始化与设备结算均通过原写入队列，不设置内存种子或旁路实体发布。

添加首次来源准备采用[添加生命周期提交](<add-intake-commit.md>)。add_lifecycle_committed 的当前操作为 prepare_intake，只替换任务，记录设备和来源库存的预期版本。闭合契约、私存完整重算及恢复拒绝由该规格规定。

### 单 UV 预留与结算

reserveUvTask(context,identity) 接收已受理的单 UV 任务与稳定执行身份。函数以内部 running 候选调用 UvAction。通过前置检查后，返回 reserve 三实体候选。任务开始与预留同次提交：task_version 与 progress_seq 各加 1。任务保存 inspect、pending_unit_id 和完整 inflight_unit。预算预留绝对脉冲 T，库存预留固定标定下的精确名义量 M。余额和确认量保持原值。

设备主机版本与存储版本均加 1。UV 位置、板位置和停止状态改为 unknown，候选保留原值与证据。unknown_reason 使用 operation_unknown。该预留不向 unresolved_effects 增加故障项。参考、协议版本、许可、模式和主液路保持原值。候选不能预写 RUNNING 或确认量。

settleUvTask(context,dispatch,saved) 只接受本次已保存的成功 PMOVE。dispatch 保存 unit_id、operation_id、service_instance_id、communication_generation、pico_request_id，来自发送前身份与登记 ticket。saved 保存 SavedActionFact 和 DurableReceipt，事件身份必须一致。当前通信代次须仍匹配。原单元、成员来源、固定标定、请求及完整发送与确认量均须对应。返回资源版本须高于原命令版本。

成功结算把预算预留转为已用，从库存余额与预留各扣 M。比例用 BigInt 精确运算并约分。UV 位置从旧候选加有符号确认量；板位置仅在旧基线已知时更新。停止状态为已知 true，证据使用保存事实 event_id。SW/COMMAND 保持 command_derived，不能改为 measured。未在 PMOVE 中返回的全局版本、许可和模式保持原值。

结算使用受控 UvSettlementContext，直接复用动作完成结果构造函数并校验输出一次，最终 task 为 succeeded。task_version、progress_seq 与存储版本各加 1，清除在途单元并保存 done。action_result 与 input_event_ids 引用同一保存事实。失败或未知结果不生成成功替换，也不补发。预留、输出校验与执行器的阶段划分遵守[复杂度治理方案](<complexity-reduction.md#uv-路径>)。

进程内 uv-task-types 保存 UvEffectTransition、UvDispatchBinding 与 UvTransitionError。转换错误为 INVALID_STATE、INVALID_IDENTITY、INVALID_FACT、PRECONDITION_FAILED。两个纯转换不执行 I/O，也不分配随机身份。

UvTaskExecutor.execute 只处理单 UV 已受理任务。调用方注入提交端口、读取端口、设备端口、事实记录器、存储门禁及 Unix 时钟。节点、执行和两个提交 UUID 预先分配。执行器先提交 reserve 并复核代次，再派发原单元。reservation_commit_ids 保存 reserve 的 commit_id。登记与观测刷盘后才调用纯结算。settle 刷盘成功后，查询同时看到三实体的新值。等待原始 ticket 不阻塞状态查询。

执行器只允许 1 个活跃调用。存储故障、未知提交结果、通信失效或不匹配事实均关闭继续。settle 失败保留最后已提交的预留与物理候选。执行器不自动重试运动，也不借失败回执发布候选。当前 Wait 执行器保持独立。

关键验证覆盖初始化到结算、原子与幂等、同步发布门禁。真实文件 Worker 与模拟 Pico 另验证单 UV 任务从预留到结算完成。settle 同步失败时，查询保持旧状态。

任务普通进度只增加 `progress_seq`。管理状态和待处置条件变化增加 `task_version`。预算修订同时增加 `plan_revision`。规则见[客户端版本契约](<../../../docs/spec/client-api.md#标识与版本>)。

## 计划静态分析与等待受理构造

`analyzeSimulationPlan(plan, snapshot, limits)` 接收已通过 PlanSchema 的计划。快照已通过结构、哈希和语义校验，上限已通过 PlanLimitsSchema。函数只读输入，返回 PlanAnalysisResult。分析采用[计划规则](<../../../docs/spec/plan-contract.md>)与[数值规则](<../../../docs/spec/numeric-contract.md>)。

静态分析覆盖 9 类动作的数值、顺序、来源、目标和容量。滴定项目的模型、标签和浓度另由完整项目受理门禁检查。设备参考、库存及互锁使用执行时状态。静态分析成功不开放这些执行条件。

PlanAnalysisResult 是闭合联合。成功为 valid=true、value=PlanAnalysis；失败为 valid=false、非空 issues 数组。PlanAnalysis 包含以下字段。

| 字段 | 闭合内容 |
|---|---|
| fixed_plan | 由原 Plan 填缺省值并深复制得到的 FixedPlan |
| liquid_actions | 按动作顺序保存加液分析项 |
| wait_actions | 各项保存 action_index 和规范正整数文本 duration_ms |
| target_totals | 按布局顺序保存全部有效液量声明的目标汇总 |

加液分析项保存 action、action_index、pump、source_id、batch_id、target_tube、requested_nl、total_steps、nominal_volume_nl、calibration_id 和 calibration_version。action 为添加、滴加、滴定、加水或 UV。UV 使用 UV 泵和 uv_pump 入口；其余使用 SYRINGE，且加水采用 valve_water 入口。batch_id 可空；UV 的 target_tube 为空。请求纳升与总脉冲为规范正整数文本，名义量使用正整数比例。

目标汇总包含 tube_id、capacity_nl、initial_nl、planned_nl 和 maximum_nl，全部量使用规范非负整数文本。capacity_nl 为正。planned_nl 按指定交付量或滴定完整预算累计；maximum_nl 为初始量与计划量之和。合法额外声明保留为 planned_nl=0 的汇总项。

PlanIssue 包含 path、code、message，以及可省略的 action_index、target_tube、minimum_request_nl 和 maximum_portions。path 是原字段的非空 JSON Pointer。最小请求和最大份数使用规范整数文本。code 固定为以下集合。

- INVALID_ACTION_ORDER、INVALID_REFERENCE、INVALID_PRECISION、OUT_OF_RANGE。
- MISSING_INITIAL_VOLUME、CAPACITY_EXCEEDED、ZERO_STEPS、INSUFFICIENT_STEPS。

分析按以下规则汇总能独立计算的错误。

- 启动只可位于首条；动作数、次数、后置清洗次数和等待时间受当前上限约束。
- 全部液量声明检查管号、精度和容量。涉及的目标必须显式声明初始量；缺失时返回 MISSING_INITIAL_VOLUME。
- 来源按活跃格位解析。来源下针深度按 Z 比例量化，正深度不足 1 脉冲时拒绝。
- 各体积按固定完整标定比例量化。零脉冲返回最小可执行请求；滴加脉冲不足配置份数时返回最大可用份数。
- 目标累计使用请求纳升，与来源引用或泵量化分别计算。某管存在无法转换的请求或初始量时，跳过该管的累计容量比较。
- 累计超容量的错误指向 /move_list，并保存 target_tube。单条初始声明超容量时，错误指向该声明。

分析仅返回整份成功结果或错误数组。动作量可超过针筒容量，分批由执行器保持总脉冲；UV 与清洗不计入目标累计。

TaskAcceptanceContext 是闭合对象，保存 task_id、action_ids、commit_id、correlation 和 now_ms。身份复用公共 UUID；动作身份在任务内唯一。correlation 从 TaskCommitCorrelation 选取 purpose、session_id、request_id、task_id、operation_id 和 logical_operation_id；其中 task_id、operation_id 必填。now_ms 为四位年份范围内的安全整数，范围为 -62167219200000 至 253402300799999。

首片纯构造器 `buildTaskAcceptance` 只生成全等待计划的候选。输入包含原始 submitted_plan、已验证 snapshot、context 和可选 limits。构造器检查 PlanSchema、上下文结构、身份关联和动作数量，再调用静态分析。计划含其他动作时返回明确的 UNSUPPORTED_ACTION 错误。

构造器返回现有 task_accepted 提交分支。task_id 必须与 correlation.task_id 相同，action_ids 长度必须等于计划长度。时间由 now_ms 转换，created_at 与 updated_at 相等。受理初值沿用[任务实体规则](<#原子业务状态>)，全等待预算为空。等待截止点在开始执行时建立。

payload.submitted_plan 保存原计划的独立深副本。任务 plan 使用分析生成的 FixedPlan；snapshot、action_ids 和 correlation 同样复制。构造器不接受另一份 FixedPlan。候选通过 TaskAcceptedDraftSchema 后返回，构造本身不写入存储。

TaskAcceptanceError 保存 code 和只读 SchemaIssue 数组。code 为 INVALID_PLAN、INVALID_CONTEXT、INVALID_SNAPSHOT、INVALID_IDENTITY 或 UNSUPPORTED_ACTION。模拟基础设施的 `prepareTaskAcceptance` 先复用快照组合校验，再调用构造器。快照失败使用 INVALID_SNAPSHOT，保留原错误路径。

候选交 JournalWriter 提交。刷盘成功后，从 readTask 取得已提交实体再装配执行器。实验名额、用途与请求去重仍由上层串行准入协调。相同受理重试保留原时间与身份。

测试覆盖 9 类静态动作、累计容量、精度边界和原路径错误。等待受理另覆盖深复制、全部身份与时间边界、零写入拒绝、刷盘后可见和多等待执行。

### 初始预算构造

`buildInitialTaskBudgets(analysis, action_ids)` 接收 analyzeSimulationPlan 的成功值，以及预分配的动作身份数组。分析值必须来自同一份已验证计划与快照。函数先复用 TaskAcceptanceContext 的 action_ids 结构规则，再检查数组长度等于固定计划长度。身份错误时抛错，不返回部分预算。

TaskBudget 记录逐动作输送额度。函数按 liquid_actions 顺序返回新的只读 TaskBudget 数组。添加、滴加、滴定、加水和 UV 各生成一项；其余动作不生成预算项。每项 action_id 按 action_index 取自输入，budget_nl 使用 requested_nl，used_steps 与 reserved_steps 均为文本 0。标定 ID 和版本直接取自该分析项。

固定量动作仍按分析的总脉冲执行；滴定以预算计算可受理脉冲额度。初始预算保存整数请求纳升，不能用名义量比例的显示值替换。UV 保留动作预算，目标管容量继续只累计入管动作。

构造器不展开分批、不创建库存预留，也不读取时钟或分配身份。返回项仅由原始值字段组成，与输入无共享可变对象。全等待任务继续得到空预算；当前受理入口的执行能力门禁保持全等待范围。

测试覆盖 5 类液体动作与空集合、原顺序及身份关联、完整标定与超安全整数数量、未约分名义量、身份错误及输入冻结。首批代码仅提供纯预算构造，完整项目受理与执行结算按依赖接入。

### 完整资源任务候选

`buildResourceTaskAcceptance(input)` 复用 TaskAcceptanceInput，另接收已通过结构与哈希校验的 TaskAcceptanceResources。应用层重新从原 submitted_plan、snapshot 与 resources 调用 analyzeTaskAcceptanceResources，不接收外部分析值或另一份 FixedPlan。上下文与身份规则复用等待候选。

成功候选保存原计划、分析生成的固定计划、引用资源子集与 buildInitialTaskBudgets 生成的预算。快照、资源和计划均为独立副本。初始状态与等待候选相同，构造本身不写存储、不分配实验名额。

`prepareResourceTaskAcceptance(input)` 接受 unknown 的 submitted_plan、snapshot、resources、context 和可选 limits。模拟基础设施先验证快照和资源输入。资源输入验证包含规范编码与项目哈希。应用层随后校验计划、上下文与完整资源依赖。快照失败使用 INVALID_SNAPSHOT；资源输入失败使用新增 INVALID_RESOURCES。完整计划与资源纯门禁失败使用新增 INVALID_PREFLIGHT，保留原 SchemaIssue 路径。TaskAcceptanceError 的其余错误码保持原含义。

完整资源候选覆盖 9 类计划动作。现有 buildTaskAcceptance 与 prepareTaskAcceptance 保持全等待范围。服务提交候选前仍须检查已装配动作、设备准备与实验名额；构造成功不开放尚未实现的动作执行。

关键功能验证复用已有夹具，覆盖以下流程。

- 混合液体计划保存资源与预算。
- 非液体计划保存空预算。
- 失效项目依赖拒绝候选。

## 完整项目与受理资源

公共 VisionProjectInput 接受未展开的项目输入。VisionProjectContent 保存固定完整内容，包含 schema_version、name、notes、concentration_basis、recording 和 end_points。输入中省略的说明与依据展开为 null，留存配置按创建时有效默认展开。固定内容不得在受理时重新填默认。字段和数值规则复用[视觉项目](<../../../docs/spec/vision-projects.md>)。

VisionProjectSnapshot 保存 vision_project_id、vision_project_version、content_hash 和 content。哈希为完整固定 content 的 RFC 8785 编码 SHA-256。VisionModelSnapshot 保存 model_id、name、model_type、input_size 和 labels。标签保存原 label_id、class_index、name、color；模型内 ID 唯一，索引按升序连续覆盖 0 至 N-1。名称、标签 ID 与颜色至少包含一个非空白字符，保留原文本。

BatchConcentrationSnapshot 保存 schema_version、batch_id、version、drug_id 和 concentration。浓度复用[批次单位](<../../../docs/spec/lab-data.md#json-文档与字段>)，允许 null 与已知 0。该快照不保存实时库存余额或预留。

TaskAcceptanceResources 是闭合对象，包含 schema_version=1、projects、models、batches 三个数组。`createEmptyTaskAcceptanceResources()` 每次返回独立空包。资源由服务目录与仓库解析后内部注入。客户端上传的模型路径或元数据不能替代已登记资源。

项目按 ID 与版本组合唯一，模型按 model_id 唯一，批次按 batch_id 唯一。同一任务可以引用同一项目的不同版本。不同模型可以重复使用标签 ID。显式提供的全部资源均校验结构、哈希与纯配置；输出只保存本计划引用的项目、全部终点所用模型和滴定来源批次。各集合按引用首次出现顺序输出。未用或停用来源不要求补齐旧批次资料。

`validateTaskAcceptanceResourcesInput(input)` 在模拟基础设施检查资源包结构和整体规范编码，再校验每个项目的内容哈希。结构失败保留原 SchemaIssue；整体编码失败返回包根路径的 INVALID_CONFIGURATION。项目哈希不符返回 INVALID_HASH，指向 /projects/{i}/content_hash。计划引用与浓度仍由纯门禁检查。

`analyzeTaskAcceptanceResources(plan, snapshot, resources, limits)` 是纯函数。参数已通过所属结构校验，快照已通过三层校验，项目哈希已核对。函数内部复用 analyzeSimulationPlan，不接受另一份 FixedPlan。返回 ValidationResult，成功值包含 analysis 与深复制后的 resources；失败仅有 issues。

纯门禁检查以下规则。

- 项目内终点名称唯一；每个模型的标签 ID 与类别索引唯一且顺序连续。
- 保持时长使用精确非负安全整数毫秒，样品体积满足 1 nl 步长，慢速不超过快速。
- 全部阈值、正数、Critical 整数与录制参数满足公共结构与项目规则。
- 每条滴定按精确项目 ID 与版本解析，不回退最新版本。终点与 Critical 标签都属于对应模型。
- 滴定来源 batch_id 必须唯一解析到批次快照。浓度与依据按视觉项目规则核对，依据声明匹配该批次 ID 与版本。
- 一个动作的全部终点共享来源、目标和一个动作预算，不为每个终点复制额度。

资源错误固定为 INVALID_REFERENCE、DUPLICATE_ID、INVALID_CONFIGURATION、INVALID_PRECISION、OUT_OF_RANGE、CONCENTRATION_MISMATCH、MISSING_CONCENTRATION_BASIS 和 INVALID_HASH。资源路径使用 /resources/projects、/resources/models 或 /resources/batches 前缀。动作项目引用错误指向原 /move_list/{i}/vision_project_id 或 vision_project_version。无法解析的依赖不用于浓度比较，独立错误继续汇总。

`prepareTaskAcceptanceResources(input)` 接受 submitted_plan、snapshot、resources 和可选 limits。模拟基础设施依次验证 PlanSchema、完整快照与资源包，再调用纯门禁。快照错误加 /snapshot 前缀，资源输入错误加 /resources 前缀，计划错误保留原路径。单独资源包校验入口仍返回包内路径。

SimulationTask 增加可省略的 acceptance_resources，使用上述闭合资源包。旧记录省略时保持省略，不自动补字段。新的全等待受理候选显式保存独立空包；后续开放滴定受理时必须保存门禁生成的完整包。字段位于任务实体，不改变 SimulationSnapshot 的几何与配置哈希含义。

资源预览与完整资源候选共用纯门禁。资源通过不表示设备已准备或模型已加载。预览不启动视觉进程、不预留库存、不创建任务。任务写入器继续负责结构与提交引用，完整项目规则由候选构造应用层复核。服务受理仍按已装配能力开放。

验证覆盖以下边界。

- 严格字段、固定默认与精确项目版本。
- 哈希和语义顺序，以及模型内标签引用。
- 浓度未知、换批依据与全部资源的引用子集。
- 深复制、原字段路径和失败结果。

项目内容重算哈希后，悬空标签或失效浓度依据仍被拒绝。

## 日志运行时校验

A0 提供日志壳、Correlation 和基础事实的严格 Schema。写入器按 event_type 注入闭合的 payload 校验器，写入和恢复均使用同一注册集合。未注册事件、缺少 payload 校验器或任一未知字段均返回校验失败；必要历史事件无法验证时进入只读诊断。

A21.1 可先用已注册事实和注入替身验证规范编码、哈希、追加及刷盘。任务、业务实体和设备观测的完整校验器在对应工作包接入前由 A0 发布。类型断言不能代替运行时校验。业务 payload 必须为对象，禁止以 null、数组或标量作为完整提交。

## 提交结果与身份

刷盘回执包含 `event_id、record_seq、record_hash、segment_id、storage_epoch`。正常返回值区分 durable、already_committed、rejected、storage_fault。

`storage_fault` 保存失败阶段、错误码、最后刷盘边界和 `write_outcome`。该字段为 not_started 或 uncertain。完整行可能已写入时使用 uncertain。失败立即增加 `storage_epoch`，冻结正常写入与旧发送回调。应用状态只在取得当前有效刷盘回执后发布。

`commit_id` 相同且规范内容相同，返回原提交。相同 ID 的内容不同，返回冲突。该规则为权威业务提交去重，不恢复客户端跨进程请求去重。

事实和结算使用独立身份。

- `fact_key` 由原 operation_id、事实类别、成员下标或 group/control 范围组成。
- 一个不可变终态的重复 R 或 RESULT 观察使用同一 fact_key。
- 同一 fact_key 出现不同终态或计数时，保存冲突证据并锁定核对。
- `settlement_key` 由原 operation_id、成员或 group 范围及 reserve、settle、release、mark_unknown 阶段组成。
- 同一阶段只生效一次；引用证据不等于消耗结算身份。

没有设备操作的管理提交使用独立节点 operation_id。结算身份不得由帧原始字节或本次观察代次重新生成。

## 故障停止证据

故障停止证据与普通诊断队列分开。内存缓冲上限为 256 条且不超过 1 MiB。缓冲保留原实例、通信代次、operation_id、观察时间和原始证据。

空间不足时保留已登记的停止目标、最新两板停止状态和缺口摘要。其余证据按最旧顺序移出，并累计缺失条数与时间范围。恢复写入时通过 recovery_committed 保存幸存证据与缺口。缺口继续保留未知量和任务锁定。

核对依据 `device_verified` 只表达核对项合格。写入物理状态时仍根据证据选择 command_derived、board_reported、operator_declared 或 measured。只有独立测量能使用 measured。

## M1 配置与夹具

`SimulationSnapshot` 保存 schema_version、profile_id、profile_version、config_id、config_version、layout、sources、calibrations、actions、bindings、resource_profiles 和 content_hash。快照明确标记 device_mode=simulated、hardware_verified=false。content_hash 对去掉自身字段后的完整对象采用 RFC 8785 编码并计算 SHA-256。

layout 复用[布局几何字段](<../../../docs/spec/lab-data.md#json-文档与字段>)，保留 schema_version、布局身份与版本。fixed_source_bindings 在快照中统一保存为 bindings。sources 固定来源身份、批次和格位，用于解析计划依赖；库存余额继续读取实时 inventory 实体。独立模拟夹具不作为真实 service.json 的能力回退值。

| 分组 | 必需字段 |
|---|---|
| layout | layout_id、version、coordinate_unit、source_grid、targets、camera_positions、waste_positions |
| sources | 来源数组；各项保存 schema_version、source_id、version、kind、batch_id、grid、capacity_ml、active |
| calibrations | 按泵保存 calibration_id、version、reference_nl、reference_steps、basis |
| resource_profiles | board、channels、direction、logic_to_steps、min_position、max_position、max_delta、min_speed、max_speed、speed_raw、operation_timeout_ms、ref_kind、home_group、capabilities |
| actions | syringe_capacity_nl、dropwise_portions、dropwise_interval_ms、pre_clean、post_clean、standalone_clean、shake、vision_final_review_timeout_ms |
| bindings | valve_water、syringe_clean、water_pump、uv_pump 到 source_id 的映射 |

resource_profiles 按运动资源保存。channels 为板内通道数组；direction 为 1 或 -1。logic_to_steps 为正的精确比例。ref_kind 保存模拟初始参考种类，当前有效参考仍读取 device 实体。capabilities 保存 motion、manual_reference、home、abort、stop_feedback、counter。home_group 可为 null。

清洗策略保存 waste_id、intake_us、dispense_us、valve_settle_ms、before_dispense_wait_ms。aspirate、syringe_dispense、water_dispense 各自保存有符号 delta_steps 与 speed_raw。前置策略另保存 cycles；后置次数由 post_clean_count 决定，独立次数由动作 cycles 决定。次数只在对应入口计算，不与另一配置次数相乘。

shake 保存 half_stroke_steps、speed_raw、dwell_ms。actions 可选 transfer_valve 保存通用取排液的 intake_us、dispense_us 和 settle_ms。输出为 500 至 2500 µs，取液与排液输出须不同，稳定时长为 0 至 60000 ms。新夹具固定为 500 µs、1500 µs 和 500 ms，参数参与哈希。旧快照可省略该对象并保持原哈希，使用阀阶段时要求对象已固定，见[加水排液阀](<water-valve-transition.md>)。其余夹具数值采用[已规定候选值](<configuration.md#候选设备参数>)，阀输出采用独立[模拟值](<../../../docs/spec/at1-engineering.md#模拟配置>)。

模拟夹具布局至少包含 2 个网格来源、1 根目标管、1 个相机位和 1 个废液位。夹具数量用于覆盖验收场景，通用快照校验按实际实体和引用检查。3 类清洗可共用废液位。来源保存稳定容器、批次和格位身份。固定水源的批次可为 null。模拟库存初始量为明确已知夹具，并与真实库存分开。

默认目标容量 3 ml、针筒容量 5 ml。容量分批测试另提供目标容量大于针筒容量的布局变体。共用清洗液源时，每循环按原语分别预留注射泵 5 ml 与 WATER 名义 1.75 ml，合计 6.75 ml。每次预留前复核当前可用库存。参考分别提供已声明与未知变体；板端仍以运动许可关闭启动。

默认快照夹具采用以下确定值。候选几何与标定引用[配置规格](<configuration.md>)；其余条目为模拟选定值，不作为实测依据。

| 项 | 默认值 |
|---|---|
| UUID | 统一前缀 00000000-0000-4000-8000-，尾部为补足 12 位的十进制标识 |
| 默认身份 | profile=11、config=12、layout=21；全部版本 1 |
| 位置身份 | 相机=31、废液=32 |
| 来源与批次 | 网格来源=41/42，格位=(0,0)/(1,0)，批次=51/52，容量各 10 ml；固定水源=43、UV 源=44，容量各 100 ml，批次与格位均为 null；全部 active |
| 网格 | 原点 (0,0.05)，X/Y 方向向量 (1,0)/(0,1) |
| 目标、废液与相机 | 管 0=(7.9,0.2)，深度 1；废液=(7.3,0.2)，深度 2；相机位置 0 |
| 入口绑定 | valve_water、syringe_clean、water_pump 绑定来源 43；uv_pump 绑定来源 44 |
| 标定身份 | SYRINGE/WATER/UV 分别为 71/72/73；注射泵 5 ml、水泵与 UV 泵各 3.5 ml，均为 200000 步；basis=simulation_fixture |
| 板与通道 | B1 的 X=[0,1]、Y=[2]、Z=[3]；B2 的 SYRINGE/WATER/CAMERA/RACK/UV 依次使用 [0]/[1]/[2]/[3]/[4] |
| 方向与比例 | X/Y 方向 -1，其余 +1；XYZ 比例依次为 39729/8、25092/5、104550/1，其余为 1/1 |
| 原始速度与能力 | 缺省 speed_raw=500；motion、manual_reference、stop_feedback、counter=true，home=false、home_group=null；abort 仅泵为 true；普通操作期限 60000 ms；行程、单段与速度上限沿用 AT1 模拟值 |
| 清洗 | 3 类共用废液 32；阀 500/1500 µs，稳定与排液前等待均 500 ms；取液 +200000@1500；并行排液为注射泵 -200000@1080、水泵 +100000@1080；前置 1 次 |
| 其他动作 | 滴加 10 份、间隔 1000 ms；振荡半程 100 步、速度 4000、停留 0 ms；最终判断期限 10000 ms |

工厂提供 manual、no_reference、large_target 3 个固定变体。默认 manual 使用 MANUAL。no_reference 使用全 NONE、profile=15、config=14、layout=21。large_target 使用 MANUAL、profile=11、config=13、layout=22，目标容量为 10 ml。变体参数不任意组合。

夹具对去掉 content_hash 的完整对象计算 RFC 8785 SHA-256，随后递归冻结对象。校验分别检查结构、内容哈希及引用、通道和行程等语义条件。工厂不填样例哈希。实时库存余额不进入快照；独立模拟库存为来源 41/42 各 10 ml、43/44 各 100 ml，预留为 0，初始化依据为带模拟证据的 operator_declared。

模拟库存夹具工厂接收调用方已验证的初始化 evidence_id，返回以上 4 个 SimulationInventoryEntity。实体 ID 与来源 ID 相同，version=1，batch_id 分别为 51、52、null、null；UUID 使用同表前缀。remaining 分别为 10000000/1、10000000/1、100000000/1、100000000/1 nl，reserved=0/1。knowledge=known，basis=operator_declared，证据为传入 UUID，设备版本、候选和未知原因为 null，未处置影响为空。工厂每次新建全部对象与数组。工厂返回初始化候选，由装配层提交首次库存。

### 快照语义校验

模拟基础设施的 `validateSimulationSnapshotInput(input, limits)` 组合结构、内容哈希和领域检查。结构错误使用 SchemaIssue。规范编码失败或哈希不一致时，返回 code=INVALID_HASH、path=/content_hash。规范编码采用权威日志的文本与容量规则。返回 ValidationResult<SimulationSnapshot>，通过时保留原输入值。

领域函数 `validateSimulationSnapshot(snapshot, limits)` 接收已通过结构校验的快照。函数只读输入，返回 SnapshotValidationIssue 数组；空数组表示通过语义校验。领域函数使用已固定的快照与上限，不读取时钟、文件或实时设备。

PlanLimits 是闭合对象，包含 max_actions、max_count、max_wait_ms，均为安全正整数。默认分别为 1000、10000、86400000，采用[配置上限](<configuration.md#资源默认值>)。调用方可传入已校验的当前配置上限；省略时使用默认值。本片用 max_count 检查前置清洗次数与滴加份数。计划动作数和等待上限留给计划分析。

SnapshotValidationIssue 包含以下闭合字段。每次调用按固定遍历顺序返回新数组。错误之间能独立判断时继续校验；依赖缺失、重复或精度无效时，跳过依赖该值的计算。

| 字段 | 含义 |
|---|---|
| path | 以 / 开头的非空 JSON Pointer，指向原快照字段 |
| code | DUPLICATE_ID、DUPLICATE_GRID、INVALID_REFERENCE、INVALID_PRECISION、OUT_OF_RANGE、INVALID_CONFIGURATION、ZERO_STEPS |
| message | 非空原因文本 |

布局和来源校验遵守[数据字段](<../../../docs/spec/lab-data.md#json-文档与字段>)与[坐标量化](<../../../docs/spec/numeric-contract.md#来源与轴位置>)。

- source_id、tube_id、camera_position_id、waste_id 分别在所属集合内唯一。批次与不同类别身份可共用 UUID。
- 来源格位仅检查活跃 grid 来源的唯一性。来源容量为 null 时保持未知；全部已声明容量和目标容量按整数纳升校验。
- 目标相机、清洗废液与入口来源必须唯一解析。入口可共用活跃来源，清洗策略可共用废液位。
- 网格的原点与方向向量按整数微逻辑单位解析。活跃来源的位置按 `origin + x*x_vector + y*y_vector` 合成，再检查 X、Y 的量化目标。
- 目标和废液分别检查 X、Y、Z 目标，相机检查 CAMERA 目标。目标范围包含端点；绝对目标与相对 max_delta 分开检查。
- 正下针深度量化为 0 时返回 ZERO_STEPS，零深度允许。来源下针深度来自计划，留给计划分析。

布局通过 createAxes 取得快照绑定的具体轴对象。来源下针深度由计划分析调用 ZAxis.validateDepth。接口、结构化结果和检查顺序见[Axis 规格](<domain-objects-and-contexts.md#axis>)。

底层 `quantizeAxisMicroPosition(requested, ratio, direction)` 接收有符号 bigint 微逻辑坐标，返回 AxisQuantization。数值入口 `quantizeAxisPosition` 解析 JSON 数字后复用同一整数计算。两入口继续作为精确算法，取整规则见[数值契约](<../../../docs/spec/numeric-contract.md#来源与轴位置>)。

M1 资源拓扑保持 XYZ 位于 B1，其余 5 个运动资源位于 B2。X 使用 2 个通道，其余各用 1 个；同板通道不得冲突。同板内可重新绑定通道。每资源检查最小位置不大于最大位置、最小速度不大于最大速度，默认速度处于区间内。

模拟 Z 的安全目标为 0，行程必须包含 0。默认正向针筒的空位为协议位置 0，正脉冲取液、负脉冲排液。针筒行程必须包含 0，容量按固定标定向下量化后至少为 1 脉冲，且不超过正向行程。标定参考脉冲是比例样本，独立于单段限制。

三类清洗保持“空针筒取液、等量排空”的固定液路。aspirate 必须为正，syringe_dispense 必须为其相反数，water_dispense 必须为正。取液名义量不得超过针筒容量。各段检查对应资源的 max_delta 与速度范围。清洗配置保存逻辑脉冲符号，执行时乘以对应资源 direction。名义计量采用逻辑脉冲绝对值，取排量保持等量。

阀输出范围采用[M1 模拟值](<../../../docs/spec/at1-engineering.md#模拟配置>)的 500 至 2500 µs。取排输出必须不同。运动期限不得超过同一模拟协议的 60000 ms。M1 的 HOME 组为空，home 必须为 false，home_group 必须为 null。其余能力位保留各自含义，动作准入按所需能力检查。

振荡检查 RACK 的单段限制与速度范围。振荡实际起点和往返路径由运行时可信位置检查。MANUAL 和 NONE 均为有效快照参考种类；执行仍检查当前设备参考和互锁。

校验测试覆盖以下情况：

- 3 个正式夹具，以及未绑定停用来源。
- 重复身份、活跃格位冲突和歧义引用。
- 容量精度、坐标精度和量化行程边界。
- 资源拓扑、清洗配置和振荡单段限制。
- 冻结输入保持不变，多项独立错误可汇总。

应用测试另确认：重新计算内容哈希后，语义错误仍被拒绝。

## M1 能力与验收

M1 的真实设备运动保持关闭。模拟库存、布局、标定、参考和项目为独立夹具。预览只读；模拟任务使用与真实任务相同的名额、版本及恢复规则。

公共契约按工作包分批冻结。M1-G0 提供首批计划 Schema、设备描述、事实与文件端口、认证与请求登记、模拟配置及可校验样例。首批并行任务只使用该基线覆盖的接口。A12、A23、A43 等后续工作包在所需业务 DTO 和校验器发布后再启动。

生成命令只生成已实现的公共 Schema。DSH Remote 与 Client 构建在 M2 接入，不能用占位产物报告已通过。

M1-G0 验证计划结构、未知字段、数值类型、HALT 参数组合、已知与未知执行量，以及端口调用的类型边界。后续跨模块验收增加刷盘门禁、停止竞争、重复事实、恢复和独立进程场景。
