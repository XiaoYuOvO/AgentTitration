# C# 泵接口兼容契约

## 兼容目标

共享服务模式保留 C# IPumpDevice 的方法签名。新 SharedServicePumpDevice 实现该接口，在内部完成分段微量加液。共享服务接收有限体积请求，负责量化、机械编排和确认量。

摄像头与速度推理持续运行。C# 移除自动补取，由服务执行并披露。视觉协作、预算与急刹遵守[视觉契约](<vision-collaboration.md>)，MCP 原生设备接口继续使用[AT1](<pico-protocol.md>)语义。

## 源码依据

| 依据 | 已核对的接口或行为 |
|---|---|
| [IPumpDevice](<H:/CSharpProjects/AITitration/AITitration.Core/Device/IPumpDevice.cs#L7>) | 属性、方法、异步返回及通知事件 |
| [PumpDevice](<H:/CSharpProjects/AITitration/AITitration.Core/Device/PumpDevice.cs#L56>) | 原串口速度、计时、运行和停止实现 |
| [TitrationDevice](<H:/CSharpProjects/AITitration/AITitration.Core/Device/TitrationDevice.cs#L62>) | 体积与时长转为流速，再设置时间并启动 |
| [AiAutoCommandQueue](<H:/CSharpProjects/AITitration/AITitration.Core/Device/AiAutoCommandQueue.cs#L59>) | 按速度运行、自动补取、预测更新与停止 |
| [滴定视图](<H:/CSharpProjects/AITitration/AITitration.UI/VM/AiTitration/AiTitrationProgressViewModel.cs#L305>) | mL/min、mL、状态显示及时间积分计量 |
| [终点处理](<H:/CSharpProjects/AITitration/AITitration.UI/VM/AiTitration/AiTitrationProgressViewModel.cs#L268>) | 内部终点切换和整次运行结束 |
| [CommandTask](<H:/CSharpProjects/AITitration/AITitration.Core/Device/CommandTask.cs#L62>) | 当前按命令声明量填 PumpedVolume |
| [数据采集视图](<H:/CSharpProjects/AITitration/AITitration.UI/VM/DataCollect/DataCollectProgressViewModel.cs#L179>) | 当前限定具体 PumpDevice 类型并按时间积分 |

这些源码仅作只读对接依据。

## 单位与职责

SetMoveSpeed 与 CurrentSpeed 使用 mL/min。InjectorVolume 和服务体积请求使用 ml。TimeSpan 表示时长，时间分量方法保留小时、分钟、秒的含义。

C# 将流速与逻辑时长转换为有限 volume_ml 及发送节奏。服务根据固定标定比例换算整数脉冲。新适配器不把旧丝杆倍率重复应用到服务量化结果。

一个 MoveForward 或 MoveBackward 表示一次逻辑泵运行，可包含多个有限请求。单个微分段完成只更新进度和计量，不提前结束整次逻辑调用。

常规速度更新作用于下一段。C# 保留最新目标速度，不积压旧速度请求。需要终止在途段时使用受控急刹。

## 方法映射

| 成员 | 新适配器行为 |
|---|---|
| Open | 发现、连接并认证共享服务，取得状态与能力；连接超时或认证失败按接口抛出连接错误 |
| SetMoveSpeed | 校验并保存最新目标流速，向运行中的分段调度器发布；不发送控制板原始速度字段 |
| SetRotateTime(TimeSpan) | 保存逻辑目标时长 |
| 时间分量方法 | 更新对应分量，保留其他分量 |
| MoveForward | 开始正向交付的逻辑运行，等待自然结束、停止或失败 |
| MoveBackward | 保留反向吸液能力；受管滴定不得把调用作为 C# 自动补取分支 |
| StopCommand | 阻止新段，对当前段请求受控急刹；确认结果后结束逻辑运行并清除剩余时长 |
| PauseAsync | 停止新段并受控急刹当前段，保留逻辑运行与剩余时长 |
| ResumeAsync | 前置条件允许时按最新目标速度继续剩余时长，等待同一逻辑运行的完成结果 |
| Disconnect | 关闭本地调度与连接；未核对段保留标识，不把断开视为完成 |
| ClearTasks | 清理本地未提交意图；保留已提交请求的关联与结果核对能力 |
| SetReadTimeout | 配置客户端等待期限；Pico 原运动截止时间保持不变 |
| InjectorVolume | 保留容量含义，与当前服务设备配置核对；不能用本地赋值覆盖服务行程和容量 |
| IsRunning | 保留根据 PumpStatus 判断逻辑运行的接口行为 |

受管滴定的机械取液由共享服务自动执行。独立手动反向操作遵守原生命令权限、资源条件与液路状态，不作为绕过当前滴定预算的通道。

零流速和零逻辑时长可用于本地设置或无运动连接测试。适配器不据此提交零体积加液请求。计划动作的正主体量规则保持独立。

StopCommand 返回成功前，需要确认当前段停止或已正常结束，并取得计量结论。受理回执不等于方法完成。未知结果返回 DeviceError，并保留诊断标识。

PauseAsync 确认停止后返回 VoidResult，原运行的完成任务继续等待。ResumeAsync 等待同一逻辑运行的 TimeSpan 结果，不再开启重复循环。多个等待者引用同一逻辑操作，确认量只提交一次。

泵局部暂停与整任务暂停分别管理。视觉用途不能通过 ResumeAsync 恢复由管理端暂停的任务，不能解除预算、故障或未知锁定。

## 视觉协作桥接

视觉桥接在设备适配器之外接收服务上下文。桥接加载 Agent 预先创建的[固定项目版本](<vision-projects.md>)，再绑定本次 C# 运行。桥接报告项目与模型就绪、内部终点切换、最终结论、结构化结果和产物。

受管滴定与独立运行显式区分。受管运行失去上下文时等待或报告错误，不能自动降级为独立加液。当前有独立运行时先结束该范围，再明确接受新绑定。

## 独立泵运行的 WS 操作

独立运行使用 vision 用途的获准泵权限。请求使用[公共封装](<client-api.md>)，量化和结果沿用[视觉有限体积](<vision-collaboration.md>)的数值规则。

| operation | payload | 处理 |
|---|---|---|
| pump_volume | logical_operation_id、pump_run_id、direction、volume_ml | 执行一段有限体积，返回确认量 |
| stop_pump_run | logical_operation_id、pump_run_id、target_request_id | 封闭本次运行范围，核对未发送或在途段并返回停止结果 |

logical_operation_id 关联一次 C# 逻辑调用。pump_run_id 关联其中一次连续调度范围，两者使用 UUID。暂停后恢复使用新 pump_run_id，原逻辑调用和计量关联保持不变。

direction 使用 dispense 或 aspirate，分别对应 MoveForward 的排出与 MoveBackward 的吸入。正体积由服务换算为设备方向和整数脉冲。

每个运行范围最多一个未完成段。stop_pump_run 先封闭范围，迟到的旧范围段不能启动；能够证明未发送的段执行量为 0。在途段使用受控急刹，完整完成和部分确认分别返回。

target_request_id 指定需核对的段，没有在途段时可为 null。只有原目标可以停止，已终结目标不能影响后续新运行。关闭范围的记录在当前进程保留，资源不足时拒绝新范围，不删除记录后重新开放旧范围。

受管滴定使用 titration_segment 与本步预算。绑定或运行模式变化时结束旧独立范围，不把旧请求改挂到新视觉上下文。独立操作影响任务依赖时按外部操作规则暂停，不能代替受管分段继续滴定。

独立段结果保留 direction 和 pump_run_id。无任务时任务字段为 null，C# 按段确认量累计逻辑运行计量，不以请求量或时长估算。

## 状态与时间

状态保留 MovingForward、MovingBackward、Paused、Idle，并继续提供 PropertyChanging 与 PropertyChanged。

CurrentSpeed 表示适配器当前的目标流速状态，不能标为实测流速。暂停或补取期间对外表达停止交付；最新目标速度另行保留，恢复时采用最新值。

TaskDuration 表示逻辑目标时长。TimeRemains 在普通暂停、任务暂停和服务补取期间冻结。补取期间原 MoveForward 调用继续等待，模型推理继续。

补取属于服务机械阶段，不作为 C# 发起的反向逻辑运行。适配器同时披露服务阶段，界面可区分补取与用户暂停。

TimeSpan 返回逻辑运行的耗时，不编码体积。补取和暂停时间独立记录。计量使用服务结果，不把等待或暂停期间的时间积分为交付量。

## 独立计量能力

新适配器同时提供 IConfirmedPumpMetering。该能力与原 IPumpDevice 分开，供队列与视图读取服务确认结果。

计量能力至少提供：

- 当前计量范围、任务与动作标识。
- 最近逻辑操作标识及已确认结果。
- 当前步骤累计确认交付量。
- 当前针筒容量、名义余量与已知性。
- 确认量及服务阶段的变化事件。

WS 段结果直接返回确认名义量。适配器按请求标识与进度位置提交，不重复累加重放结果。服务端预算与累计状态保持权威。

补取吸入量与目标交付量分开。内部终点切换不重置服务预算和累计交付量。界面需要按内部终点显示局部量时，使用服务累计量的区间差。

未知量保持未知，不能用 0、请求量或时间积分代替。脉冲、标定版本和停止依据保留在结果中。

## 需要修改的 C# 位置

| 位置 | 对接变更 |
|---|---|
| [设备构造](<H:/CSharpProjects/AITitration/AITitration.UI/VM/MainWindowViewModel.cs#L76>) | 共享服务模式选择新适配器，接入服务配置 |
| [连接测试](<H:/CSharpProjects/AITitration/AITitration.UI/Page/ConnectDevicePage.xaml.cs#L103>) | 使用共享服务状态验证，不依赖串口应答标记 |
| [自动队列](<H:/CSharpProjects/AITitration/AITitration.Core/Device/AiAutoCommandQueue.cs#L59>) | 移除本地余量驱动的自动补取，等待服务补取事件 |
| [预测更新](<H:/CSharpProjects/AITitration/AITitration.Core/Device/AiAutoCommandQueue.cs#L105>) | 把最新速度传给新适配器，调速停止采用受控急刹 |
| [队列计量](<H:/CSharpProjects/AITitration/AITitration.Core/Device/AiAutoCommandQueue.cs#L80>) | 用确认量更新 TotalPumpedVolume，移除时间乘速度估算 |
| [手动命令计量](<H:/CSharpProjects/AITitration/AITitration.Core/Device/CommandTask.cs#L62>) | PumpedVolume 使用确认量，停止后不照填声明总量 |
| [滴定计量视图](<H:/CSharpProjects/AITitration/AITitration.UI/VM/AiTitration/AiTitrationProgressViewModel.cs#L296>) | 使用确认累计量更新曲线、记录和图像标注 |
| [数据采集视图](<H:/CSharpProjects/AITitration/AITitration.UI/VM/DataCollect/DataCollectProgressViewModel.cs#L179>) | 通过 IPumpDevice 与独立计量能力读取状态，替换具体类型判断 |
| [终点处理](<H:/CSharpProjects/AITitration/AITitration.UI/VM/AiTitration/AiTitrationProgressViewModel.cs#L268>) | 区分内部策略切换、全部自然完成和人工停止 |
| [C# 启动](<H:/CSharpProjects/AITitration/AITitration.UI/App.xaml.cs#L12>) | 接收运行目录，连接服务并加载固定项目 |
| [项目初始化](<H:/CSharpProjects/AITitration/AITitration.UI/VM/AiTitration/AiTitrationProgressViewModel.cs#L109>) | 取液交由服务；录制错误告警继续，并回传结果和产物索引 |

服务依据替换本地计量校正系数。摄像头采集、推理模型和速度策略继续复用。

## 完成、取消与错误

OnEndPointComplete 的中间分支切换策略。全部终点完成的分支才发送 vision_completed。TitrationCompleted 也会在手动停止流程触发，不能直接作为自然完成依据。

切换内部终点策略前结束旧控制队列，保持单一发令方。相同服务视觉上下文继续有效，累计预算和交付量不重置。

DrainFirst 和 DrainVolume 的旧预吸液由服务初始取液策略替代，项目桥接不再次排入 C# 反向命令。默认保存视频和结构化结果；录制失败告警继续，摄像头或推理错误按视觉异常处理。

人工停止、模型错误和断开使用明确原因上报。StopCommand 本身只表达泵停止，不证明视觉终点。

取消逻辑运行时，适配器先阻止新段，再核对已提交段。取消等待不能生成新的运动，也不能把未确认执行返回成成功。日志或通信未知时保留原请求标识。

DeviceError 返回操作标识、错误码和可核对原因。错误显示沿用现有调用路径，服务侧锁定不能由本地状态赋值解除。

## 验收

C# 对接实现验收至少覆盖：

- 原接口与 TitrationDevice 方法可继续调用。
- 一个逻辑运行跨多个微分段，运行中更新最新速度。
- 服务补取期间冻结时间，持续推理并在就绪后继续。
- Stop、Pause 与 Resume 的单一完成任务和确认量。
- 急刹结束原段，确认量回报，不补发剩余。
- 多内部终点与人工停止分别报告。
- 时间积分和声明量不作为执行量。
- 断线、取消和重复回执不虚报完成或重复计量。

C# 适配器由后续对接工作实现。共享服务和固件的停止能力先按各自验证要求开放。
