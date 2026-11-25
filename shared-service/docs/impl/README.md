# 共享上位机服务实现

| 主题 | 实现入口 | 设计依据 |
|---|---|---|
| 服务启动与设备连接 | [运行会话与发现](runtime-service.md)、[Windows 文件会话](windows-file-session.md)、[模拟 AT1](simulated-at1.md) | [运行与发现](../spec/runtime-and-discovery.md)、[Windows 平台](../spec/windows-platform.md)、[模拟设备](../spec/simulated-device.md) |
| 日志与实体状态 | [写入与查询](journal-storage.md)、[发布与恢复](journal-recovery.md)、[状态投影](state-projections.md) | [持久化与恢复](../spec/persistence-and-recovery.md)、[状态提交](../spec/state-projection-commits.md) |
| 任务调度 | [固定任务和执行上下文](validated-domain.md)、[动作交接](action-sequencing.md)、[设备事务](device-transactions.md) | [领域对象](../spec/domain-objects-and-contexts.md)、[任务生命周期](../spec/command-and-task-lifecycle.md)、[错误码](../spec/error-code-boundaries.md) |
| 启动、等待、振荡与 UV | [基础动作](basic-actions.md) | [启动与等待](../spec/action-start-and-wait.md)、[振荡与 UV](../spec/action-uv-and-shake.md) |
| 移液与清洗 | [定位、阀和泵](position-valve-pump.md)、[加水、添加与滴加](liquid-transfer-actions.md)、[共用清洗](cleaning-engine.md) | [定位](../spec/transfer-and-position.md)、[加水](../spec/action-water.md)、[添加](../spec/action-add.md)、[滴加](../spec/action-dropwise.md)、[液路与清洗](../spec/liquid-path-and-cleaning.md) |
| 滴定与人工核对 | [滴定执行](titration-execution.md)、[视觉会话与加液窗口](titration-vision.md)、[人工核对](manual-reconciliation.md) | [滴定](../spec/action-titrate.md)、[预算与恢复](../spec/titration-budget-and-resume.md)、[视觉协作](../spec/vision-execution.md)、[人工核对契约](../../../docs/spec/reconciliation.md) |
| USB 摄像头 | [采集、配置与验收](usb-camera-capture.md) | [采集设计](../spec/usb-camera-capture.md) |

字段契约查询由 HTTP 层核对凭据，按名称从公共 Schema 表返回定义。生成脚本从同一张表输出离线 Schema。药品和批次的初始化读取复用表内定义。运行配置分别保存已验证的来源目录和现场库存视图及其内容哈希。服务按分区选择视图，共用详情与分页检查。现场库存与模拟任务的库存实体独立。查询页按精确分子和分母换算毫升展示值，持久化记录只保存原始比例。现场布局查询使用配置中的布局及目录来源，按执行布局查询的顺序分页，各自校验游标。管理 CLI 与 MCP 使用同一 HTTP 查询。[实验数据契约](../../../docs/spec/lab-data.md#来源目录查询)

现场编辑预览核对目录行或布局版本，按整组结果检查药品、批次、格位、库存容量和布局引用。新增来源随对应提交生成初始未知库存。盘点按整数纳升建立余额，补充沿用精确比例运算。换批按同组新批次和两个预期版本生成来源与库存候选，合并同组来源编辑后各发布一行。预览和提交均检查预留、未知影响、库存版本及最终容量。写入队列在刷盘前复核已发布的目录和库存视图。管理 CLI、MCP 和 HTTP 返回同一批候选记录。提交由服务实例的请求登记和写入队列协调，查询从初始化目录和日志发布的最新记录生成当前视图。导入提交以原件上的规范变更参与请求去重，再按当前目录计算实际写入。请求登记保存规范内容的 SHA-256，导入回执保存实际发布行数。权威提交用 import_export_id 关联原件，无基线导入时取 null。[编辑预览](../../../docs/spec/lab-data.md#现场数据编辑预览) · [导入提交](../../../docs/spec/lab-data.md#json-导入提交)

现场数据导出按范围读取已发布视图，通过运行目录文件会话保存原件并登记摘要。下载按导出身份查找登记，核对运行目录身份和原件内容。接口返回小型创建回执，文件从独立下载路由取得。[导出契约](../../../docs/spec/lab-data.md#json-导出与基线)

导入预览核对登记原件后读取当前已发布视图，按字段合并目录和布局。库存展示列使用原件核对，库存操作进入现场编辑的预留与版本检查。预览返回文件字段路径，供管理端定位重叠修改。[导入预览](../../../docs/spec/lab-data.md#json-导入预览)

服务接口与权限见[服务契约](../spec/service-contracts.md)。组件边界和运行入口见[项目文档](../../../docs/README.md)。
