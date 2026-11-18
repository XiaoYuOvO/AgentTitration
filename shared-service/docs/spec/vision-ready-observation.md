# 可信视觉就绪记录

## 边界与后续消费

承接[视觉会话核心](<titration-vision-session.md>)的当前有效VisionReady。新增专用写入口，把已确认绑定、固定项目回显及相机/模型就绪保存为权威日志事实，并支持私有索引、完整重放和恢复换代。任务、设备、预算、进度与dose_epoch保持原值；[首次窗口提交](<vision-window-commit.md>)引用原事实event_id并重新核对实时绑定，不以任意DTO直接开放窗口。

通用recordFact仍仅允许设备意图、登记和原观测。recordVisionReady(session,binding_id)要求真实TitrationVisionSession实例，通过原型入口读取ECMAScript私有状态及私有校验方法取得当前ready结果；伪造原型、同名普通属性和实例方法覆盖不能替代真实构造与就绪。调用方只传会话与绑定ID。真实WS认证与C#启动适配、加液窗口及泵段仍由后续入口接入。模拟入口使用原SimulatedVisionPort，用户待决事项：无。

## 日志契约

新增JournalEventType.VisionReadyObserved=vision_ready_observed和contracts/vision-ready-observation.ts，导出严格Draft与Record Schema。事件payload只有ready，使用完整VisionReadySchema；correlation固定保存task_id、action_id和vision_session_id。日志头service_instance_id须等于绑定实例，correlation须逐字段匹配绑定；event_id、记录顺序、哈希及时间由写入器生成。

该事件属于视觉事实，不进入BusinessCommitDraft或设备FactDraft联合。模拟日志codec以独立具体验证器装配该事件，完整重放以独立处理器复用同一私存验证。新增2份生成契约，已有业务联合及设备事实范围保持原值。

## 专用写入及私有索引

JournalWriter.recordVisionReady先检查存储准入、模拟模式和恢复门。会话须仍为当前绑定的Ready。进入原串行写边界后重新读取会话结果，完整结果须与排队前捕获逐值相同；写入器的服务实例须匹配绑定。

私有VisionReadyLedger从实际BusinessCommitState实体映射取得任务和设备，以TitrationVisionContext复核Vision/Done、固定资源、预算初值、完整机械与内容前提，再从该上下文重建完整binding并逐值比较。camera_ready和model_ready均为true，实体身份、任务版本、设备版本和进度位置匹配后才允许追加日志。

事实追加并同步成功后，才发布私有索引；同步失败返回原StorageFault并阻塞后续写入，已发布实体、事实索引和旧持久边界保持。索引按binding_id保存完整ready及receipt，并按task_id记录最后发布绑定。结果和回执深冻结，公开读取返回独立副本。

仍有效且内容相同的重复调用返回原Durable回执，不追加日志；同binding_id内容冲突拒绝。readVisionReady(binding_id)与readLatestVisionReady(task_id)提供已发布历史记录，读取不证明连接仍在线，也不开放窗口。该区分使后续提交能关联原事实，同时保留每次决策前的实时门禁。

## 重放与恢复

重放在当前已验证前缀上运行相同实体、固定资源和绑定重算，验证成功才发布索引并推进边界。合法结构和哈希仍不能替代实体、项目或实例关联。重复事实、缺少机械前置实体、错误服务头/关联字段、过期版本和伪造回显均拒绝，失败边界保留前一条已验证记录。

BusinessCommitState.fork深复制视觉索引和回执，正式恢复继续保存历史事实，但必须先提交原RecoveryCommitted。恢复中断任务及旧物理依据失效后，原会话或旧DTO不能新增就绪记录；本轮原dose_epoch即为null。历史读取继续可用，后续窗口必须重新取得当前有效绑定。

## 代码与关键验证

新增VisionReadyLedger并接入BusinessCommitState，新增JournalWriter专用方法和独立只读读取方法；不扩大通用设备事实和业务提交权限。新增codec及replay具体类，并保持完整静态装配。新增契约导出及generate入口，文档导航和原会话当前状态同步更新。

关键测试覆盖：

- 两条真实Worker机械入口后完成模拟绑定，专用记录刷盘、索引发布、幂等回执和整链重放，任务/设备/库存/预算及空窗口保持。
- 任意DTO、未就绪/已释放/断开的会话、实例不符及写入器实际实体不匹配拒绝；排队期间失效在追加前拒绝；设备recordFact与业务commit不能写入视觉事实。
- 同步前无新索引，同步故障保持原持久边界和实体，后续写入阻塞；公开副本变更不影响私存，最新绑定和原历史分别保留。
- 合法Schema及哈希篡改服务/关联/项目/版本/回显在重放拒绝，正式恢复保存历史并拒绝旧会话记录。

主Agent统一运行typecheck、generate（含build）、lint；按文件forks、单Worker、8GiB运行新增持久化测试、原视觉会话和发布时序回归。同功能最多3轮关键验证。方案先独立提交，保留用户文件和旧运行数据，M1-G2全验收后暂停人工审查。
