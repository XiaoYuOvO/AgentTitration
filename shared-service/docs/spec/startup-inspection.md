# 启动资源规划与就绪复用检查

## 范围与边界

本模块实现[启动行为](<action-behavior.md#启动>)的首个受控纯入口：根据固定后续计划计算参考资源，在当前设备已同步、空闲且运动许可可信时复用已有参考，返回完成进度候选。检查不派发命令、不建立人工参考、不声明空针筒，也不发布任务或设备。

当前纯入口仅提供已准备设备的复用分支，准备不足返回普通暂停；未决设备影响返回锁定暂停。检查结果的原子开始、完成/交接及暂停由[启动检查提交](<startup-inspection-commit.md>)发布。[ARM端口执行](<startup-arm-executor.md>)在检查之外准备运动许可；使能、可靠回零及正式Start服务按后续增量接入。正式服务继续保持[七类装配](<runtime-dropwise-service.md>)，ActionRegistry和服务准入不变。

## 参考资源规划

[资源规划](<../../src/domain/startup-resources.ts>)使用 ActionType 完整静态表和具体策略类，保留动作与参数的具体成员关联。输入为受信任 FixedPlan，应用边界先通过 ValidatedTaskDefinition 捕获固定任务。规划读取 Start 后面的动作，不从当前针筒内容删减可能执行的固定策略。

| 后续动作 | 必须准备的参考资源 |
|---|---|
| Start、Wait | 无 |
| Uv | UV |
| Shake | RACK |
| Water | X、Y、Z、SYRINGE |
| Add | X、Y、Z、SYRINGE、WATER，覆盖可能的前置清洗 |
| Dropwise | X、Y、Z、SYRINGE；正次数后置清洗增加 WATER |
| Titrate | X、Y、Z、SYRINGE、CAMERA；正次数后置清洗增加 WATER |
| Clean | X、Y、Z、SYRINGE、WATER |

结果去重并按 X、Y、Z、SYRINGE、WATER、UV、CAMERA、RACK 固定顺序输出。资源派生仅负责准备范围，不代替后续动作的库存、容量、位置和原生能力校验。

## 初始进度与受控上下文

[检查上下文](<../../src/application/actions/startup-inspection-context.ts>)提供 initialStartupProgress(definition, node_id) 要求首动作 Start、有效节点 UUID，使用固定首动作身份及下标0，生成 StartupStage.Inspect、未完成、node_index/resource_index/board_index均0、pending为空和空依赖。

StartupInspectionContext.create(input,fixed?) 使用固定定义及当前任务读回，捕获任务、设备和 now_ms 的冻结副本。仅接受 Running 的首动作 Start、无暂停/取消/在途/完成时间，全部预算预留0，当前进度逐值等于规范初始进度；设备结构及实体身份须有效，时间为安全整数且不早于任务更新时间。错误使用有限 StartupInspectionErrorCode.InvalidInput。

## 当前就绪与结果

[纯检查入口](<../../src/application/actions/startup-inspection.ts>)提供 inspectStartup(input,fixed?) 只通过受控上下文读取当前前提：

- 设备已同步，有本次通信代次及正协议状态版本，处于 Idle，armed 为可信 true，无设备未决影响。
- 所需资源的固定 motion/counter 能力及本次 capability 为可信 true，资源版本存在，参考为可信 Home 或 Manual，逻辑与板端位置可信，计数来源已知，当前位置在固定行程内。
- 使用三轴时平台能力可信且平台版本存在；使用 SYRINGE 时阀能力可信；清洗所需 WATER 存在时双泵能力可信。资源是否停止、阀输出和液路内容由后续具体操作继续复核，检查不改写这些物理量。

全部满足返回 StartupInspectionDecisionKind.Ready 及完成进度：stage=Done、completed=true、node_index增加1，resource_index为准备资源数，board_index为这些资源涉及的固定板数。依赖保存当前设备版本、各必需资源版本及适用平台版本；阀、液路版本和来源保持空，因为本步骤无对应影响。

准备不足返回 ActionDecisionKind.Pause、PauseReason.DeviceNotReady、locked=false，保留原Inspect进度；设备未决影响返回 DeviceUnknown、locked=true。已知非空或仅内容未知的液路保持原值，不在启动检查中自动清洗或清零。结果与输入引用隔离，不使用任意异常文本扩展错误码。

## 交付与关键验证

先单独提交本方案及导航，再新增三个生产文件和纯测试/夹具。纯测试覆盖完整9类静态表、零/正次数清洗及稳定去重顺序；当前正常参考复用、同一捕获下输入隔离、后续资源缺失/能力不足/未同步/未ARM普通暂停、设备未决影响锁定、非Start或非规范进度拒绝。检查完成保留全部设备、库存和预算原值，结果引用修改不能改变捕获。

回归计划分析、固定任务及现有 UV 受控上下文。运行 npm run typecheck、npm run generate、npm run lint。测试逐文件使用：

```powershell
node --max-old-space-size=8192 node_modules/vitest/vitest.mjs run shared-service/tests/application/startup-inspection.test.ts --pool=forks --maxWorkers=1 --execArgv=--max-old-space-size=8192
```

仅新增主路径和关键暂停/错误测试；同一功能最多3轮关键验证，第三轮未通过则暂停协商。保留用户文件和旧运行数据，M1-G2全部验收后停止人工审查。
