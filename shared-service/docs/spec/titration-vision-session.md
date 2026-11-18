# 滴定视觉会话核心

## 范围与交接

承接[目标排液阀](<titration-dispense-valve.md>)的Vision/Done，提供受控机械上下文、独占视觉绑定、固定项目交付、就绪回显校验及模拟视觉适配器，遵守[视觉协作](<../../../docs/spec/vision-collaboration.md>)和[项目契约](<../../../docs/spec/vision-projects.md>)。协调器产生的进程内就绪结果由[可信就绪记录](<vision-ready-observation.md>)专用入口复核并保存为日志事实；任务、设备、预算和dose_epoch保持原值。后续窗口提交引用原事实并复核当前绑定后发布mechanical_ready。

正式服务尚未装配滴定。真实WS认证、进程启动、实验写请求登记、失联处置、加液窗口和段由后续入口接入。模拟与预览使用明确的VisionPort和模拟适配器，不启动真实C#。待用户决策事项：无。

## 受控机械上下文

TitrationVisionContext捕获Running/Vision、TransferStage.Done、零selected/confirmed、固定初始预算与视觉会话、完整项目资源和完整来源依赖。父子pending及任务inflight均为空，窗口、段、补取和结论为初始空值。

入口以临时Target/Valve视图复用原TitrationDispenseValveContext的固定数据和实时机械前提，仅用于校验；对外保留原Vision/Done实体。XYZ位于固定目标且确认停止，针筒及内容可信、容量内且至少一脉冲，设备同步并允许运动，阀当前输出等于固定dispense_us。固定项目和所需模型取任务acceptance_resources，加载配置不读新版本或任意路径。

## 绑定与就绪契约

新增contracts/vision-session.ts的严格VisionBindingSchema与VisionReadySchema，生成对应JSON Schema。VisionBinding保存：

- service_instance_id、task_id、task_version、device_id、device_version及progress_seq。
- action_id、action_index、plan_revision、vision_session_id和target_tube。
- binding_id、connection_id、vision_project_id、vision_project_version及project_hash。

VisionReady包含binding完整回显和camera_ready、model_ready。结构及全部绑定字段须匹配，两个就绪声明均为true。连接身份由端口的已认证会话提供，不能以客户端自由填写的connection_id替代认证；后续WS适配负责补入该服务端身份。

项目交付携带完整绑定、固定项目及引用模型、布局、Vision机械阶段、预算/已用/预留、针筒容量与可信内容，dose_epoch保持null。该交付属于加载上下文；最终可加液上下文由后续提交发布。

## 端口与协调器

VisionPort提供connections、start、deliver和release。connections只列活连接，保存connection_id、available/occupied状态及当前binding_id。start和deliver接收AbortSignal；适配器在取消后阻止后续交付。deliver返回有类型的VisionReady，协调器仍在返回边界运行严格Schema验证。release只释放完全匹配的本次绑定，保留视觉程序及连接。

TitrationVisionSession接收VisionPort、Clock、当前实体读取器、service_instance_id及vision_ready_timeout_ms。prepare请求保存task_id、expected_task_version、滴定动作/父节点/会话身份及预分配binding_id；入口核对当前任务后捕获上下文。

协调器在单服务的单活动任务边界只持有一个会话：

1. 优先选择空闲可用连接；只有其他项目占用时返回connection_occupied。
2. 没有可用或占用连接时调用start，再确认新连接可用。
3. 在交付前保存独占绑定，交付固定项目并等待匹配就绪。
4. 就绪后复核同一连接仍持有该绑定，当前任务和设备仍逐值等于捕获实体，再返回深冻结结果。

相同请求复用原Promise及结果，保持原截止点；其他请求在原会话释放前返回busy。同一绑定的失败保留失败状态，重复调用返回原错误。release(binding_id)取消未完成等待并释放原连接的本次绑定；旧ID不能释放新绑定。连接断开、绑定替换或任务/设备改变后，ready(binding_id)返回null并使原会话失败；不会自动选择另一连接继续。

启动和加载共用一次Clock.sleep期限，超时或取消同时中止当前操作。即使适配器晚返回，协调器也在下一交付和就绪发布前检查取消及会话身份。等待参数为可计时的正Int32毫秒，实际值由有效配置注入，默认值遵守[服务配置](<configuration.md#软件等待默认值>)。失败使用本模块闭合错误枚举；上层任务驱动将其提交为相应视觉暂停。

## 模拟适配器与关键验证

SimulatedVisionPort按注入Clock模拟连接、启动和加载，保存深冻结交付；支持已有空闲连接、显式占用、断开及camera/model未就绪。启动只创建模拟连接，release保留连接并清除匹配绑定。模拟适配器不提供设备或持久化句柄。

新增关键测试使用真实排液阀结算后的Vision/Done：

- 直接可信余液和完整取液两入口经真实Worker定位/切阀后交付固定项目并就绪，任务/设备/库存/预算和空窗口保持。
- 空闲复用、无连接模拟启动、其他项目占用、同请求复用及并发busy、显式释放。
- 错误绑定/步骤/修订/项目/哈希/相机模型拒绝，机械状态或固定资源不足时在交付前拒绝。
- 启动与加载共用原期限、超时后迟到结果隔离、取消，以及就绪期间实体改变或连接失效时拒绝；失效后不自动换连接。

主Agent统一运行typecheck、generate（含构建）、lint，按文件forks、单Worker和8GiB堆运行新测试及原排液阀Worker回归。同功能最多3轮关键验证。方案和代码分开提交，保留用户文件及旧数据，M1-G2全验收后暂停人工审查。
