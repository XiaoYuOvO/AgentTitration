# 滴定原子启动与检查持久化

[应用候选](<../../src/application/tasks/titration-inspection-commit.ts>)按[提交规格](<../spec/titration-inspection-commit.md>)复用原[纯检查](<titration-inspection.md>)，将启动、固定视觉会话及Source/Target或暂停结果合为一次单任务替换。

## 候选与身份

Accepted要求首动作、空进度及空开始时间；Running保留原开始时间，允许交接后的空进度或完全匹配本次父节点与会话的初始Inspect。当前预算及固定资源仍由原检查门禁复核。任务版本各加1，进度变化时才增加progress_seq。普通及锁定暂停沿原allowed_operations，预算和物理实体保持原值。

[闭合契约](<../../../contracts/src/titration-lifecycle-commit.ts>)定义Inspect及TitrationLifecycleCommitted事件，payload显式保存vision_session_id和设备存储版本。correlation只保留本次业务关联，设备发送字段被剔除；空事实及结算键明确本提交没有设备效果。

## 私存、发布与重放

[私存匹配](<../../src/infrastructure/persistence/business-titration-inspection-matching.ts>)从当前任务和设备重算完整候选，逐值检查原资源包、预算、进度及会话。任务CAS和同步前不可见沿原BusinessCommitState与JournalWriter；生命周期门禁通过短方法聚合，保持硬复杂度上限。

[提交校验](<../../src/infrastructure/persistence/business-commit-validation.ts>)、[日志编码](<../../src/infrastructure/persistence/simulation-journal-codec.ts>)及[业务重放](<../../src/infrastructure/persistence/simulation-journal-replay.ts>)使用具体静态类。本地非模拟模式保持不支持；重放仍须通过同一私存重算。幂等返回原回执，正式恢复后的Interrupted继续拒绝旧候选。

## 验证入口

[应用测试](<../../tests/application/titration-inspection-commit.test.ts>)及[持久化测试](<../../tests/persistence/titration-inspection-commit.test.ts>)通过[夹具](<../../tests/fixtures/titration-inspection-commit.ts>)覆盖原子启动、暂停、固定会话、同步发布、幂等及完整重放。合法结构的进度、预算、会话、资源、暂停和设备版本篡改在私存及合法哈希重放中均被拒绝；项目资源篡改先重算内容哈希并确认语义仍合法，验证匹配确实使用当前权威任务。恢复后即使调整旧候选版本，Interrupted仍拒绝检查。

首轮5个文件共39项通过：新增应用8项、持久化10项，原滴定纯检查11项、滴加检查持久化9项及真实文件模拟日志重放1项。类型检查、构建及161份契约生成通过；lint为0错误、170条警告，保持基线。新提交无新增复杂度警告，原domainConflict从20降为19。只读审查未发现确定Required或关键主路径漏项，主Agent核对测试并统一验证。

本入口不发送设备命令，dose_epoch保持空；Source已由[首次来源准备](<titration-intake-preparation.md>)承接，机械执行、视觉绑定和段控制继续接入。正式服务仍为[8类装配](<service-start.md>)，M1-G2尚未完成。
