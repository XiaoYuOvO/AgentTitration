# 代码质量工具

[圈复杂度规格](<../spec/engineering-delivery.md#圈复杂度>)由根目录 [ESLint 配置](<../../eslint.config.mjs>)执行。

## 安装与命令

项目使用 TypeScript 7 构建。TypeScript ESLint parser 使用兼容的 TypeScript 6。开发工具通过[独立依赖清单](<../../tooling/lint/package.json>)和锁文件隔离。

首次准备开发环境或 CI 时，分别安装两份依赖：

```powershell
npm ci
npm ci --prefix tooling/lint --ignore-scripts
```

常用检查如下：

| 命令 | 内容 |
|---|---|
| npm run lint | 原有类型、枚举及依赖边界检查，再执行 ESLint |
| npm run test:lint | 双阈值、存量许可及 parser 回归 |
| npm run typecheck | 使用项目 TypeScript 7 检查源码与测试 |

## 双阈值与存量许可

配置使用官方 complexity 规则发出超过 10 的警告。project/complexity-limit 复用同一实现，在超过 20 时报错。

[上限规则](<../../tooling/lint/complexity.mjs>)按文件路径和函数身份查询[存量许可](<../../tooling/lint/complexity-allowances.json>)。函数身份由外层类、外层函数及本函数名称组成。消息回调包含调用目标、消息名和参数位置。

许可登记了 13 个存量函数。每项保存当前复杂度上限和暂缓原因。同文件新增超限函数仍报错；许可函数超过登记上限也报错。函数降至 20 以内、重名匹配或许可指向已移除文件时，lint 要求清理许可。警告规则始终显示存量复杂度。

[检查入口](<../../scripts/lint-complexity.mjs>)覆盖契约、共享服务及 DSH 生产源码，也检查新增 ESLint 工具。测试夹具和生成物保持原有检查。

## UV 结算

[结算主函数](<../../shared-service/src/application/tasks/uv-task-settle.ts>)的圈复杂度为 1。[结算上下文](<../../shared-service/src/application/tasks/uv-settlement-context.ts>)中的分类校验函数最高为 9。设备、库存与任务候选直接使用已确认对象，代码入口见[领域对象与执行上下文实现](<../../shared-service/docs/impl/domain-objects-and-contexts.md#固定任务与本次决策>)。
