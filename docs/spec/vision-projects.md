# 视觉滴定项目资源

## 来源与生命周期

Agent 先查询实际模型、标签和调速参数，再生成滴定项目配置，提交给共享服务。项目是独立资源，滴定动作引用项目 ID 与固定版本。

项目创建只校验保存。真实任务到达滴定步骤准备阶段时，服务启动或绑定 C#，交付该版本并等待就绪。预览与模拟不启动真实视觉进程。

C# 加载并确认项目后才允许视觉控制。实验结束或服务退出后，视觉程序保持运行，由用户关闭。

## 计划引用

滴定动作包含必填 vision_project_id 和 vision_project_version。ID 为服务分配的 UUID，版本从 1 开始，使用安全正整数。

项目修改创建新版本，已有版本保持固定。任务受理保存完整项目快照、写入时计算的内容哈希和实际模型、标签引用。读取资源和恢复项目版本检查结构、身份和版本关联。后续项目修改不影响已受理任务。

一条滴定动作对应一次完整项目运行，可包含多个内部终点。各终点使用该动作的来源并共用预算，全部自然完成后才结束滴定。

## 模型与策略发现

服务启动时从配置的本机绝对目录只读发现同名的 ONNX 与 JSON 文件。扫描仅覆盖该目录的普通文件，按 Windows 文件名顺序生成目录快照。JSON 的 `name`、`type`、`infer_size: [宽, 高]` 和 `classes` 转为公开模型快照。类别键是连续的十进制索引，标签取 `id`、`name` 和 `color`。发现过程只读取配套元数据，不运行推理。模型 UUID 由服务在运行目录登记；已有 UUID 通过[文件映射](../../shared-service/docs/spec/runtime-and-discovery.md#视觉模型文件映射)沿用。

管理端与 MCP 使用 `GET /v1/vision/capabilities` 查询项目输入契约。project_schema_versions 给出支持的版本，speed_provider_types 给出调速类型，recording_codecs 和 recording_presets 列出项目接受的录制参数，recording_defaults 与项目预览展开的默认录制设置一致。调用方可在视觉程序连接前读取这些字段，编码器的实际可用性由录制端确认。CLI 入口为 `vision capabilities`，MCP 使用 query_lab_data 的 vision_capabilities 分区。`GET /v1/vision/models` 按目录顺序分页，`items` 返回模型 ID、名称、类型、输入尺寸及 `label_count`，`next_cursor` 为 `null` 时读完。`GET /v1/vision/models/{model_id}` 返回完整模型快照及标签，模型不存在时返回 `NOT_FOUND`。

模型目录向 MCP 和 management 用途开放。游标绑定服务实例、用途、凭据版本及目录查询。

模型 ID 使用服务稳定登记的 UUID。登记和目录以小写表示，查询、项目预览、任务受理与视觉结果核对按 UUID 匹配，大小写等价。已固定项目保留原始内容及摘要，标签 ID 逐字符匹配。模型快照保存 model_id、name、model_type、input_size 和 labels。model_type 保留目录元数据的非空字符串。input_size 包含正 Int32 的 width 与 height，分别对应原 infer_size 的宽与高。尺寸结构通过不代表模型可加载或内存足够，真实就绪阶段另检查执行资源。

labels 是非空数组，按 class_index 升序排列。每项保存 label_id、class_index、name 和 color。label_id 保留原 LabelInfo.Id 的非空字符串，class_index 为非负 Int32。登记时检查索引连续覆盖 0 至 N-1，以及本模型内标签 ID 唯一。不同模型可以使用相同标签 ID。color 保留原 HTML 颜色文本，桥接使用受管目录中的实际标签对象。

Agent 使用服务返回的模型 ID 和标签 ID，不提交模型权重、训练元数据或任意模型路径。精简模型快照只保存选择依据；C# 适配从受管目录补齐原模型信息。本部署以模型文件保持不变为前提。只读发现不能调用会创建目录的旧 LoadModels 方法。

首版支持 `critical` 调速策略。

## 项目 schema

项目内容使用 schema_version=1，严格检查对象字段。

| 字段 | 规则 |
|---|---|
| name | 非空项目名称 |
| notes | 可选项目说明与浓度计算依据，固定内容中省略值展开为 null |
| concentration_basis | 可省略的批次适用声明，固定内容中省略值展开为 null |
| recording | 结构化留存选项，可省略为默认配置 |
| camera_id | 可选的已登记 USB 摄像头 UUID，权限、绑定与缺省行为见[摄像头契约](usb-cameras.md) |
| end_points | 非空有序终点对象数组 |

每个终点包含：

| 字段 | 规则与 C# 映射 |
|---|---|
| name | 非空，本项目中唯一，映射 EndPointName |
| model_id | 已登记模型，映射 ModelInfo |
| end_point_label_id | 属于该模型，映射 EndPointLabel |
| end_point_threshold | 大于 0 且不超过 1，映射 EndPointThreshold |
| end_point_hold_seconds | 非负秒数，最多 3 位小数，映射 EndPointHoldTime |
| sample_name | 非空，映射 SampleName |
| sample_volume_ml | 满足 1 nl 步长的正体积或 null；null 时不计算样品浓度 |
| titrator_name | 非空，映射 TitratorName |
| titrator_concentration_mol_l | 正有限数字，显式使用 mol/L |
| reaction_ratio | 正有限数字，映射 ReactionRatio |
| speed_provider | 类型化调速配置 |

结果以 ml 表示体积，以 mol/L 表示滴定剂浓度，反应比为无量纲。

speed_provider 包含 type=critical 和 params。params 的字段为 fast_speed_ml_min、slow_speed_ml_min、critical_label_id、critical_threshold、step_time_seconds。

快慢速度均为正，slow_speed_ml_min 不超过 fast_speed_ml_min，使用 C# 目标流速单位 mL/min。critical_label_id 属于同一模型，critical_threshold 大于 0 且不超过 1。

step_time_seconds 为 2 至 2147483647 的整数，确保现有 Critical 后阶段的整数时长仍为正。end_point_hold_seconds 必须能精确转换为非负安全整数毫秒。C# 适配器可在逻辑时长内生成更小有限段，服务不另设视觉专属单段上限。

concentration_basis 为 null 或闭合的 {batch_id,batch_version}。非 null 声明只适用于该批次的固定版本，受理时必须与动作来源批次匹配。项目创建时保存声明，受理阶段不能自动改绑到当前批次。

创建时检查纯配置与模型引用。任务受理时再检查各终点与动作来源、目标及预算的一致性。来源已知且单位为 mol/L 时，各终点浓度必须与来源数值相同，不使用浮点容差。已知 0 不按未知处理。

来源使用其他单位或浓度未知时，项目 notes 必须包含非空依据。依据说明换算或独立标定方法，concentration_basis 必须匹配当前批次。服务接受项目的显式 mol/L 声明，保留原单位与未知状态，不自动换算或证明化学计算正确。批次或版本变化后，调用方重新确认依据并创建项目版本。

每个终点使用同一动作的来源、目标与唯一预算。sample_volume_ml 是计算用的样品量，不要求等于初始或当前管液量。titrator_name 只作说明，不按名称判断来源身份。

## 留存默认值

输入 `recording` 可省略，也可省略 `save_video`、`save_images`、`image_interval_frames` 或 `recorder`。项目创建时从运行目录 `config/service.json` 的 `media.recording_defaults` 读取生效默认值展开，固定内容必须保存全部字段。若 `media.recording_defaults` 省略，服务回退内置初值：`save_video=true`、`save_images=false`、`image_interval_frames=10`、`recorder` 为 `libx265`、`slow`、`30`、`5000`。新初始化的运行目录写入该默认组以便宿主机按本地硬件编码器调整。`GET /v1/vision/capabilities` 返回当前生效的 `recording_defaults`，随配置热重载同步反映到后续新预览与新项目版本；已有固定版本保持不变。

图像保存间隔以摄像头帧数表示，范围为 1 至 2147483647。图像保存格式为 JPEG 序列。

recorder 一旦提供，必须包含 codec、preset、gop、bitrate_kb。gop 为 0 至 2147483647 的整数；bitrate_kb 为 1 至 2097151 的整数，保证旧桥接乘 1024 后仍在 Int32 范围。

codec 可选值为 libx264、h264_nvenc、h264_qsv、h264_amf、libx265、hevc_nvenc、hevc_qsv、hevc_amf、hevc_mf、librav1e、libaom-av1、libsvtav1、av1_nvenc、av1_qsv、av1_amf、libvpx-vp9、vp9_qsv、libvpx。preset 可选值为 veryfast、faster、fast、medium、slow、slower、veryslow、placebo。候选值不代表本机编码器已就绪。

视频分辨率与帧率取相机有效配置。编码器不可用或录制中途失败时，记录告警并继续实验，结果标记 missing 或 incomplete。视频故障不作为视觉失联或推理不可用。

相机或推理故障仍按[视觉协作](<vision-collaboration.md#连接健康与异常>)处理。结构化结果始终保存。

## 预吸液与机械编排

`DrainFirst` 表示滴定前预吸液。

新项目 schema 不提供 DrainFirst 或 DrainVolume。初始取液与补取统一由服务决定，C# 桥接不自行生成重复吸液。

服务复用可信同来源同批余液，在容量、行程和已知库存内尽量取满。吸入时扣来源库存，向目标管排出时计入预算。规则见[来源库存](<lab-data.md>)。

## 项目接口

| 路由 | 行为 |
|---|---|
| GET /v1/vision/projects | 有界查询项目摘要 |
| POST /v1/vision/projects/preview | 校验项目配置，返回展开后的固定内容及引用的模型 ID |
| POST /v1/vision/projects | 创建项目及版本 1，不启动 C# |
| GET /v1/vision/projects/{project_id}/versions/{version} | 读取固定完整版本 |
| POST /v1/vision/projects/{project_id}/versions | 检查 expected_project_version 后创建新版本 |

MCP 与 management 可读写项目，vision 通过视觉协作接口取得当前绑定版本。固定版本查询按项目 UUID 和正整数版本精确匹配，返回 `VisionProjectSnapshot` 中的固定内容和 `content_hash`，未找到时返回 `NOT_FOUND`。

项目目录 `GET /v1/vision/projects` 接受 limit、cursor，遵守[公共分页约定](client-api.md)。每个项目返回最新固定版本的 vision_project_id、vision_project_version、content_hash、name、end_point_count。顺序按项目首次出现在已发布资源中的位置。游标绑定实例、用途、凭据版本和该目录的项目身份、版本与内容摘要，目录变化后需重新开始分页。管理 CLI 使用 `vision project list`，可传 --limit、--cursor。MCP 使用 query_lab_data 的 vision_projects 分区，详情查询指定项目和版本，列表查询使用分页参数。

项目预览接收 `VisionProjectInput`，展开 `notes`、`concentration_basis` 和录制默认值，并返回 `content` 与按首次引用排序的去重 `model_ids`。字段或模型引用无效时返回 `VALIDATION_FAILED` 和字段位置。预览不登记写请求。

写入使用公共实例、请求字段并保存 reason 和 authorization_source。创建和修改均有界校验，不登记设备运动。

创建请求接收 `project`、`reason` 和 `authorization_source`。创建时复用预览校验、分配项目 UUID、固定版本 1，并按规范 JSON 的 SHA-256 固定展开后的内容。受理返回公共请求记录，完成结果包含 `vision_project_id`、`vision_project_version`、`content_hash` 和 `path`。创建只保存项目资源。

新增固定版本使用 `POST /v1/vision/projects/{project_id}/versions`，请求在创建项目的字段基础上提供正整数 expected_project_version。服务串行复核项目、凭据、模型引用和当前最新版本，按预期版本加一保存展开后的完整内容，返回与创建相同的结果字段。项目缺失返回 404，预期版本过时返回 409。相同用途、请求标识和内容重试返回原受理结果。旧版本仍可精确查询，已受理任务继续使用原固定版本。分页和消息上限见[服务配置](<../../shared-service/docs/spec/runtime-and-discovery.md>)。

管理 CLI 使用 `vision project new-version --project-id <UUID> --expected-project-version <版本> --project <JSON文件>`，授权与实例参数沿用创建入口。MCP 使用 save_vision_project 的 new_version 模式。初始化资源中已有的项目和通过服务创建的项目均可新增版本。重放与保留见[视觉项目版本记录](../../shared-service/docs/spec/persistence-and-recovery.md#视觉项目版本记录)。

## 加载与启动

执行任务使用配置的 C# 可执行路径、可选工作目录和参数数组。可执行路径和工作目录接受绝对路径或相对于运行目录的路径；缺省工作目录为可执行文件所在目录。服务以可见窗口创建独立进程（不使用隐藏窗口标志），以 `AGENT_TITRATION_RUNTIME_DIRECTORY` 环境变量传递运行目录。C# 桥接接受命令行参数 `--shared-service --auto-start [--runtime <目录>]`（省略 `--runtime` 时读取上述环境变量），启动后保留 WPF 界面并自动进入滴定进度页；从配置取得视觉凭据，参数数组和服务传递的环境字段均不包含令牌。

已有空闲的已认证连接时直接交付，其他项目占用时暂停等待人工处理。没有连接且配置了可执行文件时，在真实/裸板模式或 `vision.launch_in_mock=true` 的模拟联调模式下，同一服务实例只保留一个已启动且尚未退出的视觉进程。启动失败或连接前退出时进入就绪失败，后续显式恢复可重试。进程启动、连接和加载共用 `vision_ready_timeout_ms`，默认 60000 ms。超时和服务退出均保留已启动的视觉程序。缺少可执行文件或未启用模拟自动拉起时有界等待用户启动后连接。预览不创建外部视觉进程。现场实机（`mock=false`）任务继续保持仅管理端提交的权限边界。

交付关联任务、动作、项目 ID、版本和项目内容哈希。C# 加载模型并取得有效推理帧后确认就绪。一次受管运行拥有泵队列、相机和结论上报。内部终点交接及最终终点先封闭本阶段加液并核对原段停止与计量，再按最新进度上报对应的结构化结果。最终终点另行提交完成结论。录像封装或其他产物失败独立报告。结束、断开和装载失败时释放本次订阅、任务和相机。文件标识决定输出路径，终点名称仅作显示。

创建时间由服务生成，项目名称仅作展示。交付视觉项目之前，服务在当前运行目录逐级建立 `artifacts/tasks/{task_id}/{action_id}`，两个目录名均使用绑定中的小写 UUID。WS 的 context 事件用 `artifact_directory` 传递相对于该运行目录的路径。C# 用已连接服务的运行目录解析此路径，将同一个绝对动作目录交给项目输出和录像。重连或恢复同一动作时沿用已有目录及内容。目录准备失败按既有视觉就绪失败流程处理。预览和保存项目时无需分配目录。

## 结构化结果与产物

C# 使用 vision_result 上报一次终点观察。payload 包含 binding_id、vision_session_id、plan_revision、vision_project_id、vision_project_version、project_hash、progress_seq 和 result。服务从当前连接绑定取得任务与动作。上报的进度位置必须与服务当前已结算位置一致。

result 包含从零开始的 endpoint_index、固定项目使用的 model_id 和终点 label_id、started_at、ended_at、目标流速 target_flow_ml_min、计算浓度 concentration_mol_l 和 samples。每个样本保存 observed_at、label_id 及 0 到 1 的 probability。每份上报最多 256 个样本，样本按时间排列，落在起止时间内，标签属于该终点的固定模型。长序列通过 JSON 产物保存。样品量未知时浓度为 null。outcome 区分 completed、operator_stop 和 error；错误附带非空的 error_message，其余结论的 error_message 为 null。

服务按当前动作第一次尚未完成的项目终点接收结果。自然完成推进结果序号；人工停止与错误记录当前终点的部分观察，恢复后仍可报告该终点。记录保存来源绑定、已确认累计泵步数和本终点局部泵步数、标定 ID、版本及 reference_nl/reference_steps。局部步数等于累计步数减去上一已完成终点的累计步数，首个终点从零起算。读者可用步数与标定对精确换算交付量。结果记录独立于滴定终点控制、预算结算和设备命令。

视觉客户端通过 `vision_artifact` 报告当前绑定的文件。消息沿用终点上报的六个绑定与项目身份字段，`artifact` 包含客户端生成的 artifact_id（UUID）、kind、status、size_bytes 和 hash。kind 为 json、image 或 video，分别保存 JSON 序列、JPEG 图像或 Matroska 视频。动作目录内的 relative_path 由小写 artifact_id 加 `.json`、`.jpg` 或 `.mkv` 组成，服务据此确定 content_type。每份文件使用独立的 artifact_id。

首次可登记 writing、complete、incomplete 或 missing。writing 可推进至其余三种结论，同一文件的任务、动作、固定项目和类型保持一致。complete 表示客户端已关闭并封装文件，必须给出最终字节数和 SHA-256；其余状态的这两个字段为 null。服务在日志写入队列外分块核对完整文件，随后复核绑定与登记状态，刷盘后发送 `vision_artifact_recorded`，携带 request_id、artifact_id 和 event_id。同一绑定重传相同请求取得原回执。录制失败可登记 incomplete 或 missing，任务继续按原控制流程执行。pruned 由服务的历史清理产生。

WS 只传元数据与有界结果。长概率和时间序列使用分页记录或 JSON 产物，图像和视频通过产物接口读取。

| 路由 | 内容 |
|---|---|
| GET /v1/tasks/{task_id}/vision-results | 按权威提交顺序分页查询结构化终点结果 |
| GET /v1/tasks/{task_id}/artifacts | 分页读取各产物最近一次登记 |
| GET /v1/artifacts/{artifact_id}/content | 获准文件内容，支持范围请求 |

结果列表接受 `limit`、`cursor`，返回 `items` 和 `next_cursor`。每项包含 event_id、recorded_at、task_id、action_id、plan_revision、progress_seq、固定项目 ID、版本和哈希，以及上报的 result 和服务确认的 metering。公开 result 仅含终点、模型、标签、起止时间、样本、目标流速、浓度和 outcome。原始错误文本和连接绑定仅在权威存储中保留。游标绑定任务、当前结果集的末条事件、实例、用途和凭据版本；结果集变化后从首页重新读取。已知任务尚无结果时返回空页，详情已清理的任务返回空页和 `pruned: true`，未知任务返回 `NOT_FOUND`。管理 CLI 使用 `task vision-results --task-id`，分页参数为 `--limit` 和 `--cursor`。MCP 使用 `get_execution_status` 的 `detail=vision_results`。

产物索引沿用终点结果的分页、权限、任务清理和未知任务响应。每个 artifact_id 只返回最近一次登记，按该登记的权威提交顺序从早到晚排列；状态更新后旧游标失效。每项包含 task_id、action_id、固定项目 ID、版本和哈希、plan_revision、event_id、recorded_at，以及 artifact_id、kind、status、size_bytes、hash、content_type 和动作目录内的 relative_path。索引表示登记时的状态。CLI 使用 `task artifacts --task-id`，MCP 使用 `get_execution_status` 的 `detail=artifacts`。

内容读取按 artifact_id 定位已登记的 complete 文件。服务在发送正文前核对完整文件的字节数和 SHA-256，发送期间继续核实所读字节、凭据和登记状态。文件必须位于对应动作目录内，使用单一硬链接的普通文件。响应提供 Content-Type、Content-Length 和 `Accept-Ranges: bytes`。完整 GET 返回 200；单一字节范围支持 `start-end`、`start-` 和 `-length`，成功返回 206 与 Content-Range。范围无效或无法满足时返回 416 及 `Content-Range: bytes */总长度`。未知、已清理或缺失的文件返回 404，正在写入、未完成或与登记摘要不符的内容返回 409。流式读取随客户端断开释放文件资源。

视觉用途只可上报本次绑定结果及产物状态。MCP 与 management 读取脱敏结果和产物。终点观察、产物索引和已登记文件随任务详情使用同一保留期，默认 90 天。已结束且符合清理条件的任务先发布恢复基线，再按登记身份回收文件。完整文件使用登记时的长度与 SHA-256；writing 或 incomplete 的残留文件在到期时取得清理依据。missing 登记没有可回收文件。任务目录内其他文件继续归原持有者管理。清理后任务详情保留 pruned 标记。[持久化与恢复](../../shared-service/docs/spec/persistence-and-recovery.md#保留与基线)

## 验收与后续对接

验收覆盖：

- 项目创建不启动程序，任务引用固定版本。
- 多内部终点、模型标签校验与 Critical 参数。
- 默认视频、录制告警继续与结构化结果。

C# 对接增加项目加载桥接、就绪回显与结果索引。IPumpDevice 签名保持原契约，预吸液移到服务。真实联调在 C# 适配完成后执行。
