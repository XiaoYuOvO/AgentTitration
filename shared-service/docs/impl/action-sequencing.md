# 任务调度与动作交接

## 受理与能力

`ServiceApplication` 填充计划默认值，检查每个动作是否可执行，再通过串行协调器受理请求。`ActionRegistry` 持有装配时生成的动作能力列表。服务快照的 `supported_actions` 与提交计划使用同一份列表。注册表按 `move_list[action_index].action` 从九项静态驱动表选择实现。同一计划可以重复使用已装配的动作，具体参数和启动位置仍由计划校验决定。[服务入口](../../src/application/service-application.ts) · [注册表](../../src/application/actions/action-registry.ts) · [动作驱动表](../../src/application/service-task-drivers.ts)

`prepareTask` 为任务、各动作和各初始节点分配独立身份，读取本次受理的固定快照及资源，构造受理提交。首次动作准备与受理共享任务定义。受理提交持久化后服务才启动后台驱动。客户端得到任务编号，可据此查询执行结果。[受理提交](../../src/application/tasks/core/task-acceptance.ts) · [任务生命周期](../spec/command-and-task-lifecycle.md)

## 固定定义与当前状态

`ValidatedTaskDefinition` 持有计划、资源快照和固定参数的分析结果。驱动重入时传回该定义。上下文从当前任务取得动作身份、阶段、在途单元及依赖版本，再核对本次决策所需的设备或库存状态。已发布的冻结实体可复用其验证结果。独立调用入口仍可接收外部输入并验证。预算修订后以已提交任务和当前定义继续执行。[任务定义](../../src/domain/validated-task.ts) · [受控业务上下文规格](../spec/domain-objects-and-contexts.md)

滴定的来源、目标、取液和目标准备共用运行中滴定任务与当前动作身份检查。补取、首次开窗及是否允许待执行单元由具体入口决定。滴定取液后抬针和终点抬针共用请求的任务版本、动作、节点与视觉会话匹配，各自核对移液阶段。滴加的取液、目标和下一份准备同样先取得当前滴加动作，再按本阶段核对余液、预算或截止时间。

本地任务统一核对创建、开始、结束及更新时间的有效区间。开始和结束时间可为空，等待截止时间另按开始时间或创建时间核对下界。

## 步骤交接

各驱动负责一个动作，包括它的子阶段。中间动作完成提交保留动作结果，将任务推进到下一下标并清空当前进度和在途单元。驱动返回后，注册表重新读取已发布任务：同一任务的实体版本已增加、状态为运行中、下标恰好加一且两项均为空，才准备下一动作。任一条件失配返回 `invalid_handoff`。例如，两次 UV 中间穿插一次等待，第二次 UV 取自己的动作编号、预算和节点。[交接检查](../../src/application/actions/action-registry.ts) · [基础动作](basic-actions.md)

暂停后，具备设备控制等待端口的服务等待控制操作并重读任务。取消后结束驱动。末项驱动返回时，服务依据已发布的任务状态处理终结。驱动返回成功而任务仍在运行时，服务记录 `TASK_NOT_TERMINAL`。等待动作另按任务版本和当前下标绑定控制请求，截止时间到达或控制操作生效都会唤醒本次等待。[任务跟踪](../../src/application/service-application.ts) · [等待控制](../../src/application/service-wait-run.ts)
