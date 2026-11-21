# ARM成功许可的持久化

[ARM许可规格](<../spec/state-projection-commits.md>)已接入原设备状态提交。当前原生成功事实可直接建立Pico软件运动许可，后续启动检查使用该持久依据；完整Start执行链仍按后续增量接入。

## 闭合证据与投影

[原始观测](<../../../contracts/src/device-observation.ts>)复用M1ArmResultSchema，旧ARM记录的结构和结果码保持原值。reason沿用AT1协议扩展原因，在[开放边界登记](<../../../scripts/open-error-boundaries.mjs>)按导出名称精确许可。[投影证据](<../../../contracts/src/device-state-commit.ts>)只接受OK/F/SW/Idle，失败或未知事实继续保留原始记录。

[ArmStateProjector](<../../src/application/device/prepare-device-state.ts>)加入原TerminalProjector静态完整表。投影读取受控DeviceStateContext，要求本次同步连接、Unarmed、可信未许可、当前协议版本及无未决影响。终态版本严格增加，发送意图的state_version必须等于当前私存版本。

投影只更新设备及协议版本、mode和armed。许可采用command_derived，引用本次ARM事件；资源参考、位置、停止、能力、平台及完整液路保持原值。ARM不建立机械停止或实测能力依据。

## 发布与重放

[原事实匹配器](<../../src/infrastructure/persistence/business-device-state-matching.ts>)核对意图、登记和终态的身份与顺序，并调用原投影重算完整替换。已有任务在途单元时保留门禁。刷盘后发布、同内容幂等及存储故障冻结沿用原写入器；重放使用同一领域匹配。

本增量保持DeviceStateOperation.Observe及SYSTEM资源，复用原提交、日志验证器和重放处理器。正式运行准备使用原显式命令和查询，当前装配见[单Start服务](<service-start.md>)。

## 验证入口

[ARM投影测试](<../../tests/persistence/arm-state-commit.test.ts>)和[内存事实夹具](<../../tests/fixtures/arm-state-commit.ts>)覆盖直接许可、启动检查复用、版本与当前门禁、事实绑定、同步发布、故障及篡改重放。

真实模拟Pico Worker用例复用原设备端口，依次执行DISARM、新鲜SYSTEM及ARM，再直接发布ARM事实并完整重放。日志文件端口为内存夹具，该项不代表真实文件Worker验收。

两轮内5个文件共107项通过：新增ARM投影8项、设备状态提交43项、启动检查持久化8项、管理结果解析47项及独立服务启动主路径1项。服务文件其余12项未选中，不计入通过数。类型检查、构建及151份契约生成通过；lint为0错误、169条警告，本增量未新增复杂度警告。生产及调用链只读审查未发现确定Required问题，测试经主Agent静态核对和实际运行。
