# 滴加目标管定位

## 范围与固定前提

[目标准备提交](<dropwise-target-commit.md>)发布 Target/lift 后，定位依次完成抬针、目标管平移和下针，进入 Target/valve。原两实体定位、零位移推进、新鲜位置查询、私存重算和重放继续复用，预算和固定份进度保持原值。

新增 actions/dropwise-target-context.ts 捕获固定定义和当前任务设备。任务须Running、已开始且未结束，无暂停、取消、在途和清洗子进度，deadline遵守[下一份准备期限规则](<dropwise-next-portion.md#准备阶段期限传递>)；当前未完成Dropwise/Target身份和下标正确，两级pending为空。传输为Dispense/Target，目标管匹配动作，confirmed_steps为0。

固定总量和当前份量、份内及累计已送量沿用dropwisePortionMatches。selected_steps为正，且不超过当前份剩余量及全动作剩余量。唯一预算匹配请求与标定，used_steps等于累计已送量，reserved_steps等于selected_steps，其余预算预留为0。传输标定匹配固定完整SYRINGE标定。

active网格来源按固定source.x/y唯一匹配，传输来源与批次一致。来源依赖为空或唯一匹配该来源、批次、版本和库存身份；直接复用内容允许无库存捕获，补取路径保留已结算库存依据。

## 当前设备与内容

液路、针筒位置或停止未知，或存在未决影响时返回锁定DeviceUnknown。针筒及阀版本、参考、能力缺失时返回DeviceNotReady。已知未停止、针筒位置越界或完整intake依赖失配返回PreconditionFailed。

内容须已知、同来源同批、不超过容量，精确体积至少覆盖本次selected_steps名义体积。定位不要求内容等于本次排液量，可保留后续份量和分数余液；也不重新选取来源库存。

目标请求由固定target_tube通过原解析器取得位置和布局深度。通信、许可、模式、XYZ参考能力、行程、运动参数继续由nextTransferPosition复核。

## 决策、预留与查询

DropwiseTargetPositionContext浅继承共用目标上下文，限定Lift、Move、Lower。成功将父node_index加1，子阶段按Lift→Move→Lower→Valve推进，父保持Target。预算、选量、确认量、份进度及内容保持，刷新完整intake依赖并通过DropwiseProgressSchema冻结。

DropwiseTargetPositionReservation复用PositionUnit和两实体替换。预留设置父子在途，参与轴退为未知；成功结算核对原预留、任务[管理意图](<service-dropwise.md#后台执行与原期限>)、派发身份及完整 OK 终态，清空在途并原子保存位置、依赖和任务状态。已确认停止的零位移使用单任务position_advance，停止未知则发送原零步运动。

DropwiseTargetPositionQueryContext按完整定位阶段子集表选择查询，Lift/Lower缺Z版本时STATE Z，Move缺平台版本时STATE PLATFORM。复核相同目标上下文、预算及内容；只刷新设备和任务依赖，保持阶段和来源捕获。

查询锚点索引增加PrepareTarget提交，绑定原目标准备操作、提交、回执和发布后的任务及当前设备，使直接复用内容时非零Z且版本缺失可先查询。PrepareIntake锚点保持原行为；后续运动、零推进和刷新沿用原锚点。

## 工厂和发送

完整DropwiseStage定位表为Target装配新工厂，Source和Aspirate保持原入口。新运动及查询执行器浅继承原核心，使用独立Target范围，核对当前任务版本、动作身份及目标传输节点。私存预留、结算、零推进、查询及重放均经同一工厂重算。

预留刷盘后才发送，登记和原终态分别保存。同步失败或UNKNOWN保留原预留与内容，阻塞继续发送。正式恢复中断任务并保留目标预算预留，旧定位候选不能推进。

## 验证

纯候选覆盖三个阶段、固定目标深度、零推进和未知停止的零步运动、空或唯一来源捕获、完整内容与分数余液、第四份非零进度、选量及预算失配、未知和旧依赖及输入隔离。定位不得把大于本次选量的可信内容误判为错误。

独立模拟Pico测试从真实Accepted检查及目标提交、或完整来源补取抬针后目标提交开始，完成查询和定位至Valve，核对预算份状态、内容、库存及完整重放。直接入口验证非零Z缺版本从准备锚点查询。关键故障覆盖旧版本/父节点/来源及添加范围、同步前零发送、两阶段同步失败、UNKNOWN、错误锚点、私存及合法哈希重放对份量和来源依赖篡改的拒绝、正式恢复保留预算并拒绝旧预留。

新增actions/dropwise-target-context.ts、dropwise-target-position.ts及tasks/dropwise-target-position-transition.ts、query.ts、executor.ts；仅扩原定位工厂、范围和锚点。沿用枚举、浅继承和静态完整表，无新增依赖。先单独提交方案再编码，关键验证从第1轮最多3轮。运行npm run typecheck、npm run generate、npm run lint；Vitest按文件forks、单Worker、8GiB堆上限，回归滴加来源定位、目标提交和原添加目标定位。保留用户文件和运行数据，正式服务装配见[单滴加运行装配](<runtime-dropwise-service.md>)；M1-G2全部验收后暂停供人工审查。
