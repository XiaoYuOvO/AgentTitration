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

当前许可表为空。原 13 个硬超限函数已完成冗余清理与职责拆分。许可机制继续拒绝同文件新增超限、复杂度增长、失效许可及重名匹配。警告规则仍显示其余存量复杂度。

[检查入口](<../../scripts/lint-complexity.mjs>)覆盖契约、共享服务及 DSH 生产源码，也检查新增 ESLint 工具。测试夹具和生成物保持原有检查。

## 存量治理结果

本轮对应[13 项治理方案](<../../shared-service/docs/spec/complexity-reduction.md>)。官方 classic 规则的实际测量如下。

| 目标 | 原复杂度 | 当前复杂度 |
|---|---:|---:|
| [resolveDeviceMotion](<../../shared-service/src/application/actions/uv-context.ts>) | 27 | 4 |
| [validateUvActionDecision](<../../shared-service/src/application/actions/validated-uv-decision.ts>) | 27 | 3 |
| [reserveUvTask](<../../shared-service/src/application/tasks/uv-task-reserve.ts>) | 26 | 1 |
| [UvTaskExecutor.run](<../../shared-service/src/application/tasks/uv-task-executor.ts>) | 48 | 3 |
| [taskReferencesMatch](<../../shared-service/src/infrastructure/persistence/business-task-references.ts>) | 21 | 5 |
| [BusinessCommitState.prepare](<../../shared-service/src/infrastructure/persistence/business-commit-state.ts>) | 32 | 7 |
| [effectMatches](<../../shared-service/src/infrastructure/persistence/business-effect-matching.ts>) | 45 | 10 |
| [canonicalJson.visit](<../../shared-service/src/infrastructure/persistence/canonical-json.ts>) | 26 | 6 |
| [后端 openFile](<../../shared-service/src/infrastructure/platform/read-session-backend.ts>) | 28 | 8 |
| [Worker receiveMessage](<../../shared-service/src/infrastructure/platform/runtime-read-session.ts>) | 39 | 10 |
| [CLI parse](<../../shared-service/src/cli.ts>) | 21 | 2 |
| [readDiscovery](<../../shared-service/src/infrastructure/client/discovery.ts>) | 22 | 7 |
| [validateSnapshotResources](<../../shared-service/src/domain/simulation-snapshot-resources.ts>) | 38 | 3 |

新改函数均不超过 10。其余存量警告由 lint 列出。实现入口见[复杂度治理实现](<../../shared-service/docs/impl/complexity-reduction.md>)。

## UV 结算

[结算主函数](<../../shared-service/src/application/tasks/uv-task-settle.ts>)的圈复杂度为 1。[结算上下文](<../../shared-service/src/application/tasks/uv-settlement-context.ts>)中的分类校验函数最高为 9。设备、库存与任务候选直接使用已确认对象，代码入口见[领域对象与执行上下文实现](<../../shared-service/docs/impl/domain-objects-and-contexts.md#固定任务与本次决策>)。
