# 取排液定位阶段决策

## 范围与输入

取排液的 lift、move、lower、lift_after 阶段复用[固定位置解析](<transfer-location.md>)及[XY/Z 运动](<platform-motion-commit.md>)。本片生成命令或进度候选，后续执行器负责身份分配、预留、发送及终态提交。

应用层入口 nextTransferPosition 接收受控固定任务定义及定位输入。输入保存 TransferProgress、TransferPositionRequest、当前设备实体和 expected_dependencies。首次决策可用 null 作为预期依赖；已有依赖时必须与当前定位依赖完全相同。

进度和设备通过公共 Schema 校验，pending_unit_id 必须为空。只接受上述 4 个定位阶段。请求须与进度中的位置身份一致；来源请求额外带固定动作下针深度。位置从任务快照重新解析。结构、身份或阶段错误抛出 TransferPositionError，错误码为 invalid_input。

上下文复制并冻结动态输入。固定快照复用 ValidatedTaskDefinition。调用方负责验证父动作及当前任务，定位入口不改变父动作的业务范围。

## 阶段与候选

处理器按 TransferStage 使用完整静态表。

| 阶段 | 目标 | 成功后进度候选 |
|---|---|---|
| lift | Z=0 | move |
| move | 已解析的 XY | lower |
| lower | 已解析的 Z 深度 | valve |
| lift_after | Z=0 | done |

非零位移生成 MZ 或 MXY，kind 为 ExecutionUnitKind.Device。命令保持具体操作与参数关联。零位移且参与轴均已确认停止时生成 advance 候选；停止依据未知或为 false 时生成零步运动，成功结果建立本次停止依据。两类候选均包含 next_progress 和 dependency_versions。进度仅作为候选返回，pending_unit_id 和其他取排液字段保持原值。

实际运动成功后，执行器才使用下一进度。自身提交后，执行器用已结算设备刷新依赖。管理操作改变设备时保留原依赖并暂停。生成候选不会推进任务、位置、确认脉冲或存储版本。

## 当前状态与限制

每次决策复核同一设备身份、同步连接、IDLE、已知有效许可及无未决影响。Z 阶段检查 Z 的已知参考、位置、实时运动能力及固定运动配置。move 还检查 X/Y，并要求当前 Z=0 及平台运动能力。

位移按目标减当前位置计算。当前位置、目标、单段位移、速度和期限均须满足配置及 AT1 范围。MXY 使用各轴速度，期限取 X/Y 配置中较小值。MZ 使用 Z 配置。

MZ 要求当前 Z 资源版本，MXY 要求当前平台版本，包括用于确认停止的零步命令。已确认停止的零位移推进仍检查阶段前提，但不需要实际命令的版本。缺少所需版本时暂停，由执行层取得新鲜查询依据。

定位依赖保存当前 device_state_version、已知三轴资源版本及 platform_version。valve_version、liquid_path_version 为 null，sources 为空。父动作的液路及库存依赖由父动作单独管理。

预期依赖变化时返回 precondition_failed 暂停候选。设备未就绪、缺版本或不满足安全高度时使用 device_not_ready；行程、速度、期限或单段限制失败时使用 precondition_failed。有未决影响时返回锁定的 device_unknown。暂停保留当前进度。

## 代码与验证

代码位于应用动作层。PositionMotionContext 共享运动前提及具体阶段类，取排液适配层核对进度并映射下一阶段。[前置清洗](<clean-position.md>)复用同一运动核心。输入契约继续使用公共 Schema，应用层不直接依赖 TypeBox。

关键验证覆盖 4 阶段顺序与下一进度、正负位移、零位移推进、安全高度拒绝、未知参考与版本缺失。依赖变化及未决影响暂停需验证。位移、速度和期限限制、输入身份及不可变性同样验证。位置解析、执行上下文、UV 与运动投影继续回归。

验证命令为 `npm run typecheck`、`npm run lint`、`npm run generate`。关键测试使用 `node --max-old-space-size=8192 node_modules/vitest/vitest.mjs run <测试文件> --pool=forks --maxWorkers=1`。每项功能最多 3 轮关键验证，方案和代码分别提交。
