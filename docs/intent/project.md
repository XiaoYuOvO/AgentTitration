# AgentTitration 项目目标与组件边界

## 目标与交付

项目正式名称为 AgentTitration，缩写为 AT。项目让 DSH、通用 MCP 客户端和 C# 视觉软件共享同一台实验设备。共享上位机服务独占串口，关闭单个客户端会话后实验继续执行。

DSH 插件与共享服务使用 1 个 npm 包，通过 1 个 DSH bundle 同包分发 preset、skill、MCP 入口和共享服务。DSH 用户使用设备时无需配置 Python 环境。首版交付本地 `.tgz` 安装包和安装说明。

首版目标平台为 Windows 10/11。首版提供实验工具、管理 CLI，以及 DSH 中的布局与药品数据编辑面板。运行布局与药品数据采用 JSON，XLSX 用于导入导出和 CLI 编辑往返。

## 组件职责

| 组件 | 需求归属 | 文档入口 |
|---|---|---|
| DSH 插件 | bundle、preset、skill、MCP 适配及安装使用 | [DSH 插件目标](<../../dsh/docs/intent/001-dsh-plugin.md>) |
| 共享上位机服务 | 多客户端共享、实验编排、设备调度、任务与运行数据 | [共享服务目标](<../../shared-service/docs/intent/001-shared-device-service.md>) |
| PicoPython 固件 | Pico 上运行的 MicroPython 设备原语、硬件联动和板端调度 | [固件重写目标](<../../firmware/docs/intent/002-pico-firmware-rewrite.md>) |

C# 的分段微量加液适配保留为后续工作。共享服务与固件继续暴露设备原生语义，适配边界见[共享服务目标](<../../shared-service/docs/intent/001-shared-device-service.md>)。

## 跨组件约束

- 共享服务是设备串口的唯一所有者，与 Pico 一对一连接。
- MCP 适配器、视觉软件和管理客户端通过本机接口访问共享服务。
- 客户端身份、权限和实验计划由共享服务管理。
- Pico 执行整数脉冲设备原语，软件结果与实测位置、液量分别表达。
- 用户授权、未知结果锁定和重启恢复约束在各入口保持一致。

跨组件接口在[系统架构](<../spec/architecture.md>)及其引用的根目录契约中维护。组件内部方案由各组件文档维护，文档总入口见[文档导航](<../README.md>)。

## 验收边界

首版验收覆盖 bundle 安装、多客户端共享、任务生命周期、模拟视觉和 Windows 虚拟串口。各组件的验证清单见对应规格。

真实视觉滴定在 C# 适配器完成后联调。控制板完成与停止、脉冲量化、机械范围和实际液量继续实机验证。首版不设毫秒级响应验收指标。
