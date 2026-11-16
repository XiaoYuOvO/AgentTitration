# ARM成功事实的运动许可投影

## 范围

[设备状态提交](<device-state-commit.md>)接受已刷盘ARM成功终态，直接发布Pico运动许可及协议状态版本，为后续[启动准备](<startup-inspection.md>)提供可复核依据。使能、回零、Start任务执行单元及正式服务入口继续按后续增量接入。

## 闭合证据与状态

公共观测提取并复用M1ArmResultSchema，保持原ARM原始记录结构和结果码集合。reason继续接收AT1扩展原因，按原ResultHead开放边界语义审阅，在scripts/open-error-boundaries.mjs精确登记M1ArmResultSchema.reason；内部错误类型保持原约束。DeviceStateObservation中的ARM投影仅接受operation=Arm、result_code=Ok、effect=Full、basis=Software、payload.mode=Idle及正state_version。失败、未知和拒绝仍可保存原始事实，不能建立许可。

ArmStateProjector继承原TerminalProjector并加入装配期完整静态表，resource固定为SYSTEM。受控DeviceStateContext要求本次已同步连接、已绑定通信代次、当前Unarmed、armed为可信false、protocol_state_version存在且终态版本严格增加，设备无未决影响。

投影只更新设备存储version、device_state_version、protocol_state_version、mode=Idle及armed=true。armed引用本次事件，basis=command_derived，表示Pico软件许可；全部资源参考、位置、停止、能力、平台版本和完整液路保持原值。任务及库存保持原值，ARM不表示机械运动或停止已确认。

## 事实匹配与原子性

意图必须为NativeOperation.Arm，state_version等于本次私存协议版本，profile_version使用协议正版本并由原设备结果确认；终态版本严格高于请求版本。原实例、代次、操作、编号及意图→登记→观测顺序继续通过现有门禁核对。已有任务在途单元时保持拒绝。

出队及重放均从当前设备与已刷盘事实重算完整替换；陈旧请求、旧代次、缺登记或替换值篡改拒绝。刷盘前原值不可见，成功后原子发布；同内容同commit重试返回原回执，失败沿用存储冻结。日志信封、DeviceStateOperation.Observe及旧记录保持原契约。

## 实施与验证

先单独提交本规格、设备状态规格及导航，再修改contracts/src/device-observation.ts、contracts/src/device-state-commit.ts、application/device/prepare-device-state.ts及精确开放边界登记。不修改模拟Pico或正式运行准备。

新增独立arm-state-commit测试文件，复用纯内存启动受理夹具及waterPositionRuntime设备端口。关键验证覆盖ARM从Unarmed到Idle及Start就绪复用、只变更许可/版本、刷盘前原值/幂等/全重放、同步故障冻结、版本/当前门禁/事实绑定及合法哈希篡改拒绝。真实模拟Pico Worker用例经DISARM、新鲜SYSTEM和ARM生成原始事实后直接投影，并完整重放，不以预置结果替代执行。

执行npm run typecheck、npm run generate、npm run lint，逐文件运行新增测试、原设备状态提交、启动检查持久化、管理原生结果及独立服务启动回归。使用Vitest forks、单Worker和8 GiB堆；同功能最多3轮关键验证。方案与代码分开提交，保留旧运行数据及用户文件，M1-G2全部验收后暂停人工审查。
