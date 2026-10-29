# 错误类型与开放边界

## 依据与行为

本规格落实[内部错误码要求](<../intent/005-error-code-boundaries.md>)，遵守[领域模型](<../../../docs/spec/typescript-domain-model.md>)的领域划分与单向依赖。

本轮保持错误对象结构、现有技术值和 HTTP 状态。内部精确类型可以赋给开放载体；开放载体不得反向证明任意字符串属于某个枚举。

## 类型归属

| 职责 | 闭合类型与约束 |
|---|---|
| 设备端口 | 本地拒绝、发送与失步原因使用设备域枚举；reject 和帧处理器 fail 只接受实际内部来源 |
| 模拟字节传输 | 消息校验、Worker 生命周期和写入失败使用模拟传输枚举；内部关闭状态与构造参数保持精确类型 |
| 模拟 Pico | 结果码、登记码、事件码及本地原因使用对应枚举或成员子集；保持协议字节值 |
| 本地任务运行器 | 自有码使用运行器枚举；Rejected 联合转换域与 WriteRejectionCode；Blocked 只接运行器阻塞子集 |
| UV 执行器 | 自有码与 UvTransitionErrorCode 联合；Rejected、Blocked 分别保留实际成员；block 只接阻塞分支 |
| 后台驱动与服务 | drive 返回执行器失败码联合或 null；服务阻塞记录另联合服务自身固定诊断码 |
| API 工厂 | 通常接 ApiErrorCode；服务应用工厂另接 ServicePreparationErrorCode |
| 客户端与 CLI | 本地客户端异常接客户端码或发现码；CLI 使用自身错误类型和 CliErrorCode，输出格式保持原样 |
| 视觉校验 | 固定业务问题的辅助参数使用已有 VisionResourceCode；通用问题列表保持开放汇总 |
| 文件会话 | readSessionFault.code 接 ReadSessionErrorCode；路径错误在进入会话域前显式映射 |
| 原生文件操作 | Win32 调用名、本地检查名、NT 故障操作与写入兜底码使用平台实现可共享的有限类型 |
| 候选文件 | 本地错误使用 CandidateErrorCode；阶段包括基础阶段及发布前后验证阶段 |
| 日志写入器 | 本地错误使用所属枚举；本地故障阶段只包含 sequence、append、sync |

枚举放在拥有该概念的层。平台实现共享类型可放在平台内部公共模块；ports 和 contracts 继续接收开放汇总，不导入基础设施或任务实现枚举。保持 VERSION_CONFLICT 与 version_conflict 的领域和值差异。

## 状态与映射

LocalTaskRunner 的 Rejected 接收自身拒绝码、LocalTaskTransitionErrorCode 和 WriteRejectionCode。Blocked 的底层 StorageFault 保存在独立 fault 中，不并入顶层阻塞枚举。

UvTaskExecutor 的预留转换错误进入 Rejected，结算转换错误进入 Blocked。COMMUNICATION_GENERATION_CHANGED 可用于两个分支。每个分支的精确类型必须覆盖原调用路径。

ServiceApplication 的受理未知码、恢复阻塞码和后台异常码与执行器失败码联合。内部 Promise 和 Map 保留该有限联合，TaskView.execution_blocked 的公共字符串边界保持开放。

UV 预检继续显式映射到 ServicePreparationErrorCode 或 ApiErrorCode。INVALID_STATE、INVALID_IDENTITY、INVALID_FACT 沿用 HTTP 500 回退；PRECONDITION_FAILED 沿用 HTTP 409。重新定义公开错误分类属于后续议题。

CLI 与基础设施分别拥有错误类。最终格式化同时识别本地客户端错误和 CLI 错误；未知异常继续归类为 CLIENT_ERROR。HTTP 业务响应内的开放错误码原样输出。

## 平台与持久化

原生操作名由项目调用点选定，可以闭合。Win32CallError.code 来自 GetLastError，继续使用 number。NTSTATUS、DOS 码和平台原始诊断继续开放。

文件会话的故障 operation 来自请求操作、会话技术操作、后端方法及 NT 故障操作。故障 phase 与会话生命周期 ReadSessionPhase、证据阶段 ReadEvidencePhase 分开建模。

readSessionFault 返回精确的会话故障类型。原生写入故障可以绕过该工厂进入 Worker 响应，故共享 FaultSchema 的 code、operation、phase 继续承接开放 PlatformFault。不能把该 Schema 仅收窄为 ReadSessionErrorCode。

CandidateError.code、StorageFault.code 和 PlatformFault.code 继续承接原有平台透传值。本地构造入口使用枚举；处理本地码与平台透传码的混合工厂保留开放参数。不得以 Enum | string 声称已经收紧。

候选文件的基础阶段为 prepare、create、append、sync、publish、open、read、verify、close。验证失败只产生 open、read、verify、close。发布前后阶段通过静态映射转换，覆盖 pre_publish_ 和 post_publish_ 对应结果。组合过程仍使用有限类型。

候选关闭异常合成的平台故障沿用现有 file_port_threw 值。该码由平台故障构造职责提供，避免平台依赖持久化枚举。

NT backend_invalidated.reason 继续保存诊断文本，不增加无实际分派需求的失效类别。ProcessPort.code 本轮保持开放；稳定分类在实现启动器时再确定。

## 自动检查

npm run lint 增加错误边界检查。检查覆盖 code、error_code 及错误模型的机器原因、操作和阶段声明。内部失败返回、阻塞记录和构造辅助函数也必须保留精确类型。

检查用声明位置及类型事实区分内部产生点与开放边界。允许范围明确记录公共载体、协议接收字段、系统原始码、诊断文本和混合透传工厂的原因。新增开放声明必须经过语义审阅；未知声明不能自动获得豁免。

规则必须拒绝已确认内部参数或字段放宽为 string，以及相应闭合集合中的裸字面量。已有枚举检查继续覆盖成员引用。规则不把任意出现字符串的 message、JSON 或第三方 keyword 当成内部错误枚举。

## 验证与交付

按设备与模拟、平台与持久化、任务与客户端分组验证。每组先完成类型检查，再运行受影响关键测试。自动检查另覆盖内部放宽、合法开放边界与独立格式断言。

最终执行 lint、构建及 Schema 生成，并核对公开错误接收、平台透传和 UV HTTP 状态。每项关键功能最多验证 3 轮。完成后同步实现说明并提交代码，等待人工复审。
