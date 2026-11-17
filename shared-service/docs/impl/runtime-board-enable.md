# 模拟运行会话的双板使能

[RuntimeBoardPreparation](<../../src/infrastructure/runtime/runtime-board-preparation.ts>)按[双板规格](<../spec/runtime-board-enable.md>)接管原HALT、RECOVER及SYSTEM准备，并在ARM前建立本次B1、B2使能基线。当前仅用于固定模拟Worker；hardware_verified保持false。

## 顺序与发布依据

stop核对原无活动HALT的OK/F/BOARD、目标0、两板Confirmed及增长版本，沿原ConfirmPumpStop提交停止依据。prepare按该返回版本RECOVER并查询投影SYSTEM，要求当前Unarmed、armed可信false及有效协议版本。

两次enable按B1、B2顺序执行，分别要求对应板的OK/F、Software或Board依据、Confirmed及严格递增版本。最后SYSTEM投影须仍为Unarmed/false，且协议版本精确等于末次使能结果。返回后，[原设备会话](<../../src/infrastructure/runtime/runtime-simulated-device.ts>)才ARM并继续RACK停止与液路声明。

所有命令仍经过RuntimeDeviceCommands和原JournalDevicePolicy保存意图、登记和终态。未知或不匹配结果在保存原事实后停止准备；原会话失败路径关闭Worker，不撤销已发布记录。使能不替代运动许可、物理参考、停止或空针筒依据。

## 验证入口

[边界测试](<../../tests/application/runtime-board-preparation.test.ts>)使用原NativeResult类型验证六命令顺序、准确投影参数、停止/许可/使能前提、末次SYSTEM版本及异常停止。测试只在本地脚本状态中模拟投影，不修改生产已发布实体。

[正式CLI测试](<../../tests/service/service-run.windows.test.ts>)的preparedBoards核对原HALT双板确认先于RECOVER、两条ENABLE及同操作终态、后续Unarmed SYSTEM与ARM新鲜版本。单加水用例的两次启动均通过发布链检查，原库存累计扣减、通信代次隔离及旧文件字节保持断言继续有效。

两轮内5个文件共83项通过：新准备器6项、启动父驱动14项、协议管理结果47项、模拟Pico15项及正式CLI单加水/重启1项；CLI其余12项未选中。首轮类型检查、构建、157份契约生成及82项回归通过；第二轮仅修正测试中的终态匹配，类型检查和lint复核及失败CLI目标通过。lint为0错误、169条警告；生产与测试只读审查未发现确定Required。

正式服务仍为[七类能力](<runtime-dropwise-service.md>)；完整Start、滴定及M1-G2继续按目标推进。
