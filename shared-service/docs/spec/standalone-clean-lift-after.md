# 独立清洗末次抬针

## 范围与前提

[各次液路循环](<standalone-clean-cycle.md>)全部完成后，本入口将 Z 抬至安全高度 0，独立父进度进入 Done，completed 保持 false。中间 LiftAfter 继续循环交接，末次抬针完成后由[父动作收尾](<standalone-clean-completion.md>)提交完成结果。正式服务保持现有受理范围。

CleanActionProgressSchema 的活动阶段增加 Done，允许 Done/completed=false 保存抬针结果；原 Done/completed=true 继续表示父动作已完成。其他动作的进度 Schema 保持原值。

StandaloneCleanLiftAfterContext 通过 StandaloneCleanContext 核对固定任务、独立身份、运行及无暂停取消在途，限定 LiftAfter、空期限且 cycle_index+1 等于固定 cycle_count。使用 cleanLiftSourcesMatch 复核固定清洗液和 WATER 来源、批次、来源版本及库存身份，按库存身份去重。

完整依赖使用 parallelPumpDependencyVersions，保留双泵资源与两种来源的捕获库存版本。已知空针筒、双泵已知位置和停止依据、资源版本以及无未决影响为必要前提。未知内容或泵状态返回 DeviceUnknown；内容非空、来源失配、完整依赖失配或已知未停止返回 PreconditionFailed。设备就绪、参考、许可、行程及 Z 版本沿用 PositionMotionContext。

## 运动、纯推进与结算

专用上下文调用原 PositionMotionContext 的 LiftAfter，目标是安全高度 0。Z 非零时创建 MZ；已确认停止的零位移生成 position_advance；零位移且 Z 停止未知时仍生成 MZ0。新上下文采用已有 StandaloneCleanPositionDecision，成功只将 stage 改为 Done 并增加 node_index。

StandaloneCleanLiftAfterReservation 复用 createPositionUnit、reservePositionDevice、projectPositionDevice 及原两实体装配，直接维护父 pending_unit_id 与 inflight_unit。预留保留 LiftAfter，Z 依据退为未知候选。完整成功后清除在途，Z 为 0 且停止，从投影设备刷新完整双泵依赖并保留原来源。设备运动之外的资源、液路、库存、预算及循环保持原值。

prepareStandaloneCleanLiftAdvance 只接受上下文的 Advance 决策，构造原 position_advance 单任务草稿，设备和库存保持原值。已知条件由私存重算，不能通过纯推进跳过实际运动。

## 工厂、执行与恢复

Clean 定位工厂改为完整 CleanStage 表：初始四个阶段保留原初始定位与查询工厂；LiftAfter 选择专用抬针工厂，支持运动与纯推进，查询未支持；其他阶段保持未支持。原初始上下文及执行范围继续限定首次定位。

StandaloneCleanLiftAfterExecutor 浅继承 PositionExecutor，绑定专用 Clean/LiftAfter 范围，核对当前任务版本、动作与父节点，专用上下文错误普通拒绝。保持原刷盘后发送、意图、登记、观察和成功结算。私存预留、原基值结算及完整重放均通过同一阶段工厂重建，日志 Schema 和格式保持原值。

同步前保留此前发布状态，失败保留原状态或原预留。UNKNOWN 保留未知 Z 与原在途。正式恢复中断任务并保留原在途及设备未决影响，拒绝旧结算。

## 验证

独立 Pico Worker 实际串联两次取液、等待、排液阀和双泵，再执行末次 MZ 到 0。核对独立父 Done、completed=false、来源与 WATER 依赖保留、库存预算原值和完整重放。

初始化前将废液深度固定为 0，沿原定位规则走已知零位移下针。完成各次液路后验证抬针纯推进零发送。另从已完成两次液路的内容构造独立声明夹具，初始化新的实际模拟 Pico 及权威日志，Z=0 且停止未知；核对纯推进拒绝、专用执行器实际 MZ0、两实体结算和完整重放。未知内容或泵状态、非空及已知未停止须在专用上下文返回对应暂停，并在执行器拒绝时保持零发送和原状态。中间循环、来源失配、WATER 旧依赖和错误请求拒绝。私存及合法哈希重放拒绝两阶段下一进度或依赖篡改，验证预留刷盘前零发送、结算刷盘前不发布、同步失败、UNKNOWN 及恢复后旧结算拒绝。

运行类型检查、构建及 Schema 生成和 lint，回归独立初始定位与循环、前后置末次抬针及定位提交。关键测试按文件执行，从第 1 轮计数，最多 3 轮。遵守[项目约定](<../../../AGENTS.md#功能交付与验证>)，方案先单独提交再编码。
