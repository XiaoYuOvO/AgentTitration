# 软件分发验收

本阶段在 Windows 10 x64、Node.js 24.19.0、npm 11.17.0 和 DSH 0.2.0-rc.2 上使用独立运行目录验证。设备模式为 `simulated`，能力报告为 `hardware_verified=false`。验收范围由[交付验收与依赖](../spec/implementation-plan.md)规定。

| 范围 | 验收依据 |
|---|---|
| 现场数据与布局 | 从安装包挂载 DSH Host 和六项 Remote，分页读取现场数据，核对编辑预览、版本冲突、库存盘点、补充与换批，以及机械布局更新。[Host 验收](../../scripts/test-dsh-host.mjs)、[面板操作](../../scripts/test-dsh-panel.mjs)、[布局操作](../../scripts/test-dsh-layout.mjs) |
| 文件往返 | 面板预览和提交导入文件，下载 JSON/XLSX 并复核内容和字节附件。工作簿用例覆盖服务端解析。[工作簿测试](../../shared-service/tests/lab-workbook-import.test.ts) |
| 视觉目录与项目 | 已有模型按文件映射沿用 UUID。新模型登记可在发布中断后继续，重启复用同一 UUID。独立 CLI 与 MCP 读取相同的分页模型和标签，项目固定版本经过日志恢复。[运行目录恢复](../../shared-service/tests/service/runtime-recovery.windows.test.ts)、[CLI 和 MCP](../../dsh/tests/mcp-runtime.windows.test.ts)、[项目登记](../../shared-service/tests/vision-project-ledger.test.ts) |
| 视觉结果与产物 | 模拟视觉连接上报结果及产物。服务按任务读取终点和产物索引，核验长度与 SHA-256 后提供正文或字节范围。已登记产物随可清理任务回收，重启继续处理清单。[服务集成](../../shared-service/tests/service/service-run.windows.test.ts)、[结果记录](../../shared-service/tests/persistence/vision-result.test.ts)、[正文校验](../../shared-service/tests/service/vision-artifact-content.test.ts) |
| 运行管理 | 管理端重载已开放的限额与保留策略；轮换或撤销凭据后拒绝旧凭据。保护未结束任务、当前库存和已发布清理依据。[配置重载范围](../../shared-service/docs/spec/runtime-and-discovery.md)、[凭据验证](../../shared-service/tests/service/credentials.test.ts)、[恢复与保留期](../../shared-service/tests/service/runtime-recovery.windows.test.ts) |
| 安装与使用 | 从发布 tgz 离线安装，检查两条命令、原生依赖和共享服务独占。DSH 预设挂载 skill 和 MCP；卸载后从独立连接查询已受理任务。实际 DSH 界面覆盖无实验会话、明暗主题、Tab 焦点和键盘预览保存。另一空配置使用 DSH 插件管理器安装及卸载，核对注册变化。[包验收](../../scripts/test-package.mjs)、[安装说明](../../dsh/docs/impl/local-package-installation.md) |

本次交付包由源码 `846aa1c7` 构建，大小为 48,563,446 字节，SHA-256 为 `b1772e40a093d84c7562a10b72c072dc11ef58c7e4a296273cf11c76e71a7bc0`。界面实测使用前一份验收包。已逐字节核对两份包的 `dist/dsh/client.js`，SHA-256 均为 `895282fed24aa51dd84f79204edbc9c2cfcdf6eb8050640a1ef99c0994f2719b`；最终包另行通过独立安装、Host、Remote 和面板组件测试。

构建者用[发布命令](../spec/engineering-delivery.md#发布与版本)生成 tgz 及对应清单。清单中的包字节数、SHA-256 和 Git 提交标识该次自动化验收的输入。界面验收使用 DSH 的 web 配置和模拟服务，使用者可在相同配置下复核。

模型目录验收读取 ONNX 的配套元数据，未运行模型推理。板端 MicroPython、串口实机传输、泵与机械运动进入实机联调阶段；C# 加载模型和真实滴定按后续对接阶段验收。
