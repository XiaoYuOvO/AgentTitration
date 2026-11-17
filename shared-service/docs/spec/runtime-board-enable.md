# 模拟运行会话的双板使能基线

## 范围与依据

每个新模拟设备会话在已确认无活动HALT、RECOVER和SYSTEM之后，显式建立B1、B2使能基线，再允许ARM及原七类动作。该顺序遵守[操作矩阵](<../../../docs/spec/at1-control.md#操作允许矩阵>)，用于后续Start复用本次已准备设备。正式Start准入、任务级Enable节点及可靠HOME不在本轮范围。

新模拟Worker已实现B1/B2 ENABLE，固定CAPS和配置仍为home=false。使能成功仅保存软件/板端确认事实，不建立运动许可、参考、位置或空针筒依据，不声明实机验证。其他设备或未知使能结果按原准备失败路径停止启动。

## 准备器与顺序

新增infrastructure/runtime/runtime-board-preparation.ts，定义RuntimeBoardPreparation。选项为commands:Pick<RuntimeDeviceCommands,"execute">及current:()=>SimulationDevice；构造时保存选项。prepare():Promise<void>拥有以下顺序，RuntimeSimulatedDevice在本次参考建立后调用：

1. 从当前私存取得正协议状态版本，发送target_id=0的HALT，沿原ConfirmPumpStop提交两板停止依据。结果必须为本HALT的OK/F/BOARD，target_id=0，两板StopState.Confirmed。
2. 使用HALT返回状态版本、profile_version=1执行RECOVER，随后STATE SYSTEM并投影。当前私存必须为Unarmed、armed可信false及正协议版本；返回的HALT版本须新于初始版本。
3. 按B1、B2顺序执行ENABLE。每个结果要求operation=Enable、OK、effect=Full、basis为Software或Board、返回board等于本次请求、enable_status=Confirmed，协议状态版本严格递增。未确认结果保存原事实后立即失败，不发送下一板或ARM。
4. STATE SYSTEM并投影，要求私存仍Unarmed且许可可信false，协议版本精确等于最后ENABLE结果。返回后，原运行会话按该新鲜版本ARM，再继续原SYSTEM、RACK停止及液路声明。

原运行会话的HALT/RECOVER/SYSTEM逻辑由本准备器接管，既有参考、资源查询和停止投影语义保持。所有命令仍使用原RuntimeDeviceCommands、单端口及JournalDevicePolicy；每个发送意图、登记和终态按原规则保存。准备失败关闭Worker，保留日志及最后已发布值，原保活和退出归属不变。

固定B1/B2是当前模拟Worker的完整板集合，不从运动能力推断实机使能能力。SYSTEM只更新本次协议基线；使能事实不包装成ARM或物理参考证据。

## 文件及验证

先单独提交本方案及[运行准备条目](<runtime-uv-service.md#设备准备>)与导航，再编码。仅新增准备器、应用边界单测，修改RuntimeSimulatedDevice及正式CLI测试的preparedLiquid顺序断言。NativeOperation等闭合类别沿用原枚举，不新增公共Schema或依赖。

关键验证：

- 正常HALT→RECOVER→SYSTEM→ENABLE B1→ENABLE B2→SYSTEM，准确版本及两板身份；边界测试用原NativeResult类型与有限返回，不绕过私存修改生产实体。
- 停止未确认、ARM许可未关闭、ENABLE未知/错板/旧版本、末次SYSTEM不一致及执行异常均停止准备，不提前继续后续命令。
- 正式CLI单加水的两次启动及库存/数据保持用例，在发布链中核对HALT原终态→RECOVER→两板ENABLE原终态→新鲜SYSTEM→ARM；新旧通信代次保持各自关联。
- 回归原启动父驱动、协议管理结果及模拟Pico，保留七类能力和恢复门禁。

主Agent统一执行npm run typecheck、npm run generate、npm run lint；测试使用Vitest forks、单Worker和8GiB堆：

```powershell
node --max-old-space-size=8192 node_modules/vitest/vitest.mjs run shared-service/tests/application/runtime-board-preparation.test.ts --pool=forks --maxWorkers=1 --execArgv=--max-old-space-size=8192
node --max-old-space-size=8192 node_modules/vitest/vitest.mjs run shared-service/tests/service/service-run.windows.test.ts -t "真实CLI单加水完成并去重" --pool=forks --maxWorkers=1 --execArgv=--max-old-space-size=8192
```

同功能首轮即计数，最多3轮，第三轮仍失败则暂停协商。保留用户文件和旧运行数据。当前未决用户决策：无；M1-G2全部验收后暂停人工审查。
