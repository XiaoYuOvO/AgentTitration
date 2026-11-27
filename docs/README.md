# AgentTitration 文档

M3 联调使用[本机行程、工作位与清水通路](impl/field-workstation.md)核对当前机构。

| 组件 | 目标与约束 | 设计与契约 | 实现与运行 |
|---|---|---|---|
| 跨组件 | [项目目标](intent/project.md) | [系统架构](spec/architecture.md) | [集成与构建](impl/README.md) |
| 共享上位机服务 | [服务目标](../shared-service/docs/intent/001-shared-device-service.md) | [服务架构](../shared-service/docs/spec/architecture.md) | [运行、动作与持久化](../shared-service/docs/impl/README.md) |
| DSH 插件 | [使用场景](../dsh/docs/intent/001-dsh-plugin.md) | [插件架构](../dsh/docs/spec/architecture.md) | [MCP 入口](../dsh/docs/impl/README.md) |
| PicoPython 固件 | [重写目标](../firmware/docs/intent/002-pico-firmware-rewrite.md) | [固件架构](../firmware/docs/spec/pico-firmware.md)、[正式固件重写方案](../firmware/docs/spec/firmware-rewrite-plan.md) | [固件实现状态](../firmware/docs/impl/README.md) |

## 按问题查阅

| 主题 | 设计依据与入口 |
|---|---|
| 连接服务与提交请求 | [发现服务](spec/service-discovery.md)、[客户端权限](spec/client-access.md)、[客户端 API](spec/client-api.md)、[请求一致性](spec/request-consistency.md) |
| 单 Agent 实验闭环 | [工具合并与按需披露](../dsh/docs/spec/single-agent-experiment-cycle.md)、[同会话模拟与对照验收](../dsh/docs/impl/experiment-cycle-acceptance.md) |
| 编写实验计划 | [DSH 计划工作区](../dsh/docs/spec/plan-workspace.md)、[模型与工作台实测](../dsh/docs/impl/README.md#实验工作台验收)、 [计划格式](spec/plan-contract.md)、[实验数据与布局](spec/lab-data.md)、[体积与脉冲](spec/numeric-contract.md)、[任务与动作生命周期](../shared-service/docs/spec/command-and-task-lifecycle.md) |
| 视觉滴定与人工核对 | [项目与模型](spec/vision-projects.md)、[USB 摄像头](spec/usb-cameras.md)、[配置与采集验收](../shared-service/docs/impl/usb-camera-capture.md)、[摄像头设置](../dsh/docs/spec/camera-settings.md)、[视觉消息](spec/vision-collaboration.md)、[受管视觉联调验收](spec/managed-vision-acceptance.md)、[录像与裸板复现](../shared-service/docs/impl/managed-vision-acceptance.md)、[C# 泵适配](spec/csharp-pump-compatibility.md)、[人工核对](spec/reconciliation.md) |
| 图像定量与标准曲线 | [实验目标](intent/bradford-standard-curve.md)、[分析与工具契约](spec/standard-curve-analysis.md)、[实现](impl/standard-curve-analysis.md)、[测量记录](spec/lab-data.md#测量记录与固定-roi-标定) |
| 连接 Pico 与控制板 | [AT1 词汇表](spec/at1-glossary.md)、[传输协议](spec/pico-protocol.md)、[停止与运动许可](spec/at1-control.md)、[工程边界](spec/at1-engineering.md)、[执行时序](spec/pico-execution-sequences.md)、[外围硬件](../firmware/docs/spec/peripheral-hardware.md)、[裸板诊断服务](../shared-service/docs/spec/windows-platform.md#裸板诊断服务) |
| 构建、安装与验收 | [交付要求](spec/engineering-delivery.md)、[验收依赖](spec/implementation-plan.md)、[软件分发验收](impl/software-distribution-acceptance.md)、[M3 实机联调验收](impl/hardware-acceptance.md)、[CLI 与 MCP 集成验证](impl/m1-g1-acceptance.md)、[插件打包](../dsh/docs/spec/build-delivery.md)、[本地安装](../dsh/docs/impl/local-package-installation.md) |
| 校准、孔心登记与手动定位 | [工作台操作](../dsh/docs/spec/workbench-calibration.md)、[孔心登记校准](spec/workbench-calibration.md#孔心登记校准)、[毫米布局与迁移](spec/lab-data.md#工作台孔位)、[共享服务校准接口](../shared-service/docs/spec/workbench-calibration.md) |
| 修改类型或行为 | [领域类型约定](spec/typescript-domain-model.md)、[枚举与分派目标](intent/typescript-enums-and-dispatch.md)、[固定任务与执行上下文](../shared-service/docs/spec/domain-objects-and-contexts.md)、[构建质量检查](impl/code-quality.md) |
