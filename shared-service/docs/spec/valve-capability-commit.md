# 阀能力状态投影

## 目标与契约

[加水阀执行器](<water-valve-executor.md>)需要当前已知的 VALVE 能力。成功 CAPS 阀页通过[设备状态提交](<device-state-commit.md>)建立该依据，供正式运行会话准备使用。

DeviceStateObservation 的成功 CAPS 载荷资源增加 VALVE。能力资源使用单独的 DeviceStateCapabilityResource 类型，包含原运动资源及 VALVE。原 DeviceStateMotionResource 的范围保持原值。公开操作仍为 observe，资源为 VALVE。

能力结果要求 OK、effect=N、basis=SW。意图 CAPS 页须匹配结果页。实例、通信代次、操作、请求编号及意图、登记、观测顺序沿用[事实匹配规则](<device-state-commit.md>)。写入器出队和重放从当前私存重算完整设备替换。

## 依据与更新

阀页要求 next_page 为 -1 或大于当前页。已报告的输出范围须非负且下界不大于上界。verified=true 时，unit 须为 US，输出上下界须已知。max_delta、min_speed 和 max_speed 须为空，阀输出不使用步数速度。

verified=true 将 can_move 保存为 capabilities.VALVE 的 board_reported 已知值，证据只引用本次终态事件。verified=false 将已有能力退为未知候选；原候选继续保留。

每次提交仅增加设备存储版本及 device_state_version。液路内容、阀输出和阀版本保持原值。运动资源、其他能力、通信、许可和未决影响保持原值。任务及库存保持原值，hardware_verified 保持 false。

能力投影只证明当前连接报告的阀输出支持。实际切阀仍检查本次运动许可、安全高度及阀版本。虚拟空针筒继续使用[显式模拟声明](<simulation-liquid-reset.md>)。

## 结构与验证

能力按资源通过完整静态处理器表分派。共同能力发布由基类负责，步数资源和阀各自核对单位及数值字段。原查询与终态投影继续使用既有处理器。

关键验证覆盖以下路径：

- 阀能力刷盘发布、未验证退为候选及完整重放。
- 查询页和事实身份失配拒绝。
- 输出单位或边界无效时拒绝，其他物理值保持原值。
- 同步前不可见，同步失败保留原能力。
- 真实文件 Worker 与模拟 Pico 发布阀能力并重读完整链，初始日志保持原字节。

原阀输出、泵与平台能力、液路声明、UV 及服务启动继续回归。验证使用 npm run typecheck、npm run generate 和 npm run lint。关键测试逐文件使用 forks、单 Worker 和 8 GiB 堆上限。同一功能最多 3 轮，方案与代码分别提交。
