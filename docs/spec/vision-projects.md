# 视觉滴定项目资源

## 来源与生命周期

Agent 先查询实际模型、标签和调速参数，再生成滴定项目配置，提交给共享服务。项目是独立资源，滴定动作引用项目 ID 与固定版本。

项目创建只校验保存。真实任务到达滴定步骤准备阶段时，服务启动或绑定 C#，交付该版本并等待就绪。预览与模拟不启动真实视觉进程。

C# 加载并确认项目后才允许视觉控制。实验结束或服务退出后，视觉程序保持运行，由用户关闭。

## 计划引用

滴定动作包含必填 vision_project_id 和 vision_project_version。ID 为服务分配的 UUID，版本从 1 开始，使用安全正整数。

项目修改创建新版本，已有版本保持固定。任务受理保存完整项目快照、内容哈希和实际模型、标签引用。后续项目修改不影响已受理任务。

一条滴定动作对应一次完整项目运行，可包含多个内部终点。各终点使用该动作的来源并共用预算，全部自然完成后才结束滴定。

## 模型与策略发现

服务从配置的模型目录只读加载 ONNX 与对应 JSON 元数据，形成模型目录。依据见[C# 模型读取](<H:/CSharpProjects/AITitration/AITitration.ML/ModelFolder.cs>)。

`GET /v1/vision/capabilities` 返回支持的项目 Schema 版本、调速与录制类型。`GET /v1/vision/models` 按目录顺序分页，`items` 返回模型 ID、名称、类型、输入尺寸及 `label_count`，`next_cursor` 为 `null` 时读完。`GET /v1/vision/models/{model_id}` 返回完整模型快照及标签，模型不存在时返回 `NOT_FOUND`。

M1 模拟服务从启动时校验的视觉资源读取模型目录。模型目录向 MCP 和 management 用途开放，游标绑定实例、用途、凭据版本及目录查询。CLI 使用 `vision model list --runtime <目录>`，支持 `--limit` 和 `--cursor`。模型详情使用 `vision model get --runtime <目录> --model-id <UUID>`。

模型 ID 使用服务稳定登记的 UUID。模型快照保存 model_id、name、model_type、input_size 和 labels。model_type 保留目录元数据的非空字符串。input_size 包含正 Int32 的 width 与 height，分别对应原 infer_size 的宽与高。尺寸结构通过不代表模型可加载或内存足够，真实就绪阶段另检查执行资源。

labels 是非空数组，按 class_index 升序排列。每项保存 label_id、class_index、name 和 color。label_id 保留原 LabelInfo.Id 的非空字符串，class_index 为非负 Int32。登记时检查索引连续覆盖 0 至 N-1，以及本模型内标签 ID 唯一。不同模型可以使用相同标签 ID。color 保留原 HTML 颜色文本，桥接使用受管目录中的实际标签对象。

Agent 使用服务返回的模型 ID 和标签 ID，不提交模型权重、训练元数据或任意模型路径。精简模型快照只保存选择依据；C# 适配从受管目录补齐原模型信息。本部署以模型文件保持不变为前提。只读发现不能调用会创建目录的旧 LoadModels 方法。

首版只支持 critical 调速策略，映射到现有[Critical 实现](<H:/CSharpProjects/AITitration/AITitration.Core/Auto/CriticalTitrationSpeedProvider.cs>)。指数与分阶段策略不在首版可选集合中。

## 项目 schema

项目内容使用 schema_version=1，严格检查对象字段。

| 字段 | 规则 |
|---|---|
| name | 非空项目名称 |
| notes | 可选项目说明与浓度计算依据，固定内容中省略值展开为 null |
| concentration_basis | 可省略的批次适用声明，固定内容中省略值展开为 null |
| recording | 结构化留存选项，可省略为默认配置 |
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

结果单位依据[C# 计算](<H:/CSharpProjects/AITitration/AITitration.UI/Util/EndPointResultValuePanel.xaml.cs#L29>)：体积为 ml，滴定剂浓度为 mol/L，反应比为无量纲。服务不把其他浓度单位的裸数直接传入该字段。

speed_provider 包含 type=critical 和 params。params 的字段为 fast_speed_ml_min、slow_speed_ml_min、critical_label_id、critical_threshold、step_time_seconds。

快慢速度均为正，slow_speed_ml_min 不超过 fast_speed_ml_min，使用 C# 目标流速单位 mL/min。critical_label_id 属于同一模型，critical_threshold 大于 0 且不超过 1。

step_time_seconds 为 2 至 2147483647 的整数，确保现有 Critical 后阶段的整数时长仍为正。end_point_hold_seconds 必须能精确转换为非负安全整数毫秒。C# 适配器可在逻辑时长内生成更小有限段，服务不另设视觉专属单段上限。

concentration_basis 为 null 或闭合的 {batch_id,batch_version}。非 null 声明只适用于该批次的固定版本，受理时必须与动作来源批次匹配。项目创建时保存声明，受理阶段不能自动改绑到当前批次。

创建时检查纯配置与模型引用。任务受理时再检查各终点与动作来源、目标及预算的一致性。来源已知且单位为 mol/L 时，各终点浓度必须与来源数值相同，不使用浮点容差。已知 0 不按未知处理。

来源使用其他单位或浓度未知时，项目 notes 必须包含非空依据。依据说明换算或独立标定方法，concentration_basis 必须匹配当前批次。服务接受项目的显式 mol/L 声明，保留原单位与未知状态，不自动换算或证明化学计算正确。批次或版本变化后，调用方重新确认依据并创建项目版本。

每个终点使用同一动作的来源、目标与唯一预算。sample_volume_ml 是计算用的样品量，不要求等于初始或当前管液量。titrator_name 只作说明，不按名称判断来源身份。

## 留存默认值

输入 recording 可省略，也可省略 save_video、save_images、image_interval_frames 或 recorder。项目创建时展开服务有效默认，固定内容必须保存全部字段。首版缺省为 save_video=true、save_images=false、image_interval_frames=10。

图像间隔单位为摄像头帧数，映射[现有保存器](<H:/CSharpProjects/AITitration/AITitration.Core/Media/PeriodicImageSaver.cs>)，范围为 1 至 2147483647。启用图像时使用 JPEG 序列。

recorder 一旦提供，必须包含 codec、preset、gop、bitrate_kb。gop 为 0 至 2147483647 的整数；bitrate_kb 为 1 至 2097151 的整数，保证旧桥接乘 1024 后仍在 Int32 范围。首版默认采用[C# 配置器](<H:/CSharpProjects/AITitration/AITitration.UI/Util/Record/FfmpegRecorderBuilder.cs>)的 libx265、slow、30 和 5000。

codec 可选值为 libx264、h264_nvenc、h264_qsv、h264_amf、libx265、hevc_nvenc、hevc_qsv、hevc_amf、hevc_mf、librav1e、libaom-av1、libsvtav1、av1_nvenc、av1_qsv、av1_amf、libvpx-vp9、vp9_qsv、libvpx。preset 可选值为 veryfast、faster、fast、medium、slow、slower、veryslow、placebo。候选值不代表本机编码器已就绪。

视频分辨率与帧率取相机有效配置。编码器不可用或录制中途失败时，记录告警并继续实验，结果标记 missing 或 incomplete。视频故障不作为视觉失联或推理不可用。

相机或推理故障仍按[视觉协作](<vision-collaboration.md#连接健康与异常>)处理。结构化结果始终保存。

## 预吸液与机械编排

DrainFirst 表示滴定前预吸液，依据见[命令分派](<H:/CSharpProjects/AITitration/AITitration.Core/Project/TitrationCommand.cs#L105>)与[泵操作](<H:/CSharpProjects/AITitration/AITitration.Core/Device/TitrationDevice.cs#L62>)。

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

MCP 与 management 可读写项目，vision 通过视觉协作接口取得当前绑定版本。固定版本查询按项目 UUID 和正整数版本精确匹配，返回 `VisionProjectSnapshot` 中的固定内容和 `content_hash`，未找到时返回 `NOT_FOUND`。M1 模拟服务从已校验的运行时视觉资源读取项目。CLI 命令为 `vision project get --runtime <目录> --project-id <UUID> --version <版本>`。

项目预览接收 `VisionProjectInput`，展开 `notes`、`concentration_basis` 和录制默认值，并返回 `content` 与按首次引用排序的去重 `model_ids`。字段或模型引用无效时返回 `VALIDATION_FAILED` 和字段位置。预览不登记写请求。CLI 使用 `vision project preview --runtime <目录> --project <JSON 文件>`。

写入使用公共实例、请求字段并保存 reason 和 authorization_source。创建和修改均有界校验，不登记设备运动。

创建请求接收 `project`、`reason` 和 `authorization_source`。M1 创建时复用预览校验、分配项目 UUID、固定版本 1，并按规范 JSON 的 SHA-256 固定展开后的内容。受理返回公共请求记录，完成结果包含 `vision_project_id`、`vision_project_version`、`content_hash` 和 `path`。CLI 使用 `vision project create --runtime <目录> --project <JSON 文件> --service-instance-id <UUID> --request-id <UUID> --reason <说明> --authorization-source <依据>`。创建只保存项目资源。

版本更新检查当前最新项目版本，防止两个编辑者覆盖彼此意图。被任务引用的版本持续受保护。分页和消息上限见[服务配置](<../../shared-service/docs/spec/configuration.md>)。

## 加载与启动

服务使用配置的 C# 可执行路径、工作目录和参数数组。C# 桥接取得运行目录，使用显式配置的视觉凭据建立连接；命令行不携带令牌。

已有空闲可用连接时交付项目，否则启动程序并等待。启动与项目加载共用 vision_ready_timeout_ms，默认 60000 ms。其他项目占用视觉端时暂停等待处置，不终止其运行。

交付关联任务、动作、项目 ID、版本和项目内容哈希。C# 就绪确认回显这些字段，匹配后再检查目标位置、液路和相机条件。

创建时间由服务生成，项目名称仅作展示。C# 结果目录由服务按任务和动作 ID 分配，不用项目名称拼接任意目录。

## 结构化结果与产物

C# 回传各终点的结论、模型与标签、概率序列、确认交付量、目标流速、时间、计算结果和错误。共享服务的确认量是计量依据，C# 不使用时间积分覆盖服务用量。

每条结果关联任务、动作、固定项目、终点下标及对应进度位置。内部终点的局部用量按服务累计确认量之差计算。

样品量未知时，计算结果明确标为不可计算。错误、人工停止和自然完成分别表达。结果留存或上传不重新解释为视觉终点批准。

产物使用 artifact_id、kind、relative_path、content_type、size_bytes、hash 和状态。状态为 writing、complete、incomplete、missing 或 pruned。产物保存在服务分配的任务目录；视频完成并封装后才标 complete。

WS 只传元数据与有界结果。长概率和时间序列使用分页记录或 JSON 产物，图像和视频通过产物接口读取。

| 路由 | 内容 |
|---|---|
| GET /v1/tasks/{task_id}/vision-results | 结构化结果 |
| GET /v1/tasks/{task_id}/artifacts | 产物索引 |
| GET /v1/artifacts/{artifact_id}/content | 获准文件内容，支持范围请求 |

视觉用途只可上报本次绑定结果及产物状态。MCP 与 management 读取脱敏结果和产物。历史结果按任务详情的 90 天默认策略保留，清理后保留 pruned 标记。

## 验收与后续对接

验收覆盖：

- 项目创建不启动程序，任务引用固定版本。
- 多内部终点、模型标签校验与 Critical 参数。
- 默认视频、录制告警继续与结构化结果。

C# 对接增加项目加载桥接、就绪回显与结果索引。IPumpDevice 签名保持原契约，预吸液移到服务。真实联调在 C# 适配完成后执行。
