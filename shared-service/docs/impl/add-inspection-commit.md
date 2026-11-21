# 添加启动与检查持久化

[检查提交入口](<../../src/application/tasks/add-inspection-commit.ts>)按[提交规格](<../spec/state-projection-commits.md>)原子保存添加启动和检查结果。入口只生成任务替换候选，设备发送仍由后续阶段执行器负责。

## 任务启动与决策

入口从固定定义读回当前任务，核对预算、时间及初始进度。Accepted 在内部转换为 Running/Inspect，随后调用原[检查决策](<../../src/application/actions/add-inspection.ts>)。Running 保留原开始时间，支持上一动作完成后清空进度的添加。

普通推进保存 Source 或 PreClean。暂停保存 Inspect 及原暂停原因。未知余量或未决影响使暂停锁定，只提供 Cancel、Reconcile；普通前提暂停提供 Resume、Cancel。设备原未知状态和未决影响均保留。

提交增加任务存储版本和 task_version。progress 变化时才增加 progress_seq，预算及固定计划保持原值。候选深复制并冻结，调用方输入保持原值。

## 私存与重放

[闭合契约](<../../../contracts/src/add-lifecycle-commit.ts>)新增 Inspect 单任务变体。[操作校验器](<../../src/infrastructure/persistence/add-lifecycle-validation.ts>)在装配时建立完整静态表，提交与记录分别编译对应 Schema。

[生命周期匹配](<../../src/infrastructure/persistence/business-add-lifecycle-matching.ts>)取得私存当前任务和设备，核对设备版本后重建整个检查候选。任务版本继续经过原 CAS。合法哈希记录也须通过同一业务匹配。

同步前查询保持旧任务。同步成功后一次发布启动、进度或暂停。同步失败保持原任务，并由写入器阻止后续提交。重复身份返回原回执，正式恢复后的任务拒绝旧检查。

## 验证入口

[应用测试](<../../tests/application/add-inspection-commit.test.ts>)覆盖首次启动、后续添加、初始进度及暂停。测试区分未知余量与已有未决影响，检查锁定权限和进度序号。

[持久化测试](<../../tests/persistence/add-inspection-commit.test.ts>)从初始化和 Accepted 日志开始。跳过清洗后继续提交原首次取液准备，并核对完整重放。负例覆盖同步前可见性、旧候选排队、同步失败、业务篡改与正式恢复。

第 2 轮通过 6 个回归文件、59 项测试。修正受理夹具后，第 3 轮通过新增的 2 个文件、16 项测试。最终验证覆盖 8 个文件、75 项测试。类型检查、构建及 121 份 Schema 生成通过。lint 为 0 条错误、116 条复杂度警告，警告总数保持原值。
