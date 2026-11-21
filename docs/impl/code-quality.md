# 代码质量工具

[ESLint 配置](<../../eslint.config.mjs>)和[检查入口](<../../scripts/lint-complexity.mjs>)执行[圈复杂度规格](<../spec/engineering-delivery.md#圈复杂度>)。

## 安装与命令

TypeScript 7 用于项目构建。ESLint parser 使用兼容的 TypeScript 6，依赖由[独立工具包](<../../tooling/lint/package.json>)锁定。

```powershell
npm ci
npm ci --prefix tooling/lint --ignore-scripts
```

| 命令 | 内容 |
|---|---|
| `npm run lint` | 检查类型用法、枚举、依赖和圈复杂度 |
| `npm run test:lint` | 验证阈值、豁免匹配和 TypeScript parser |
| `npm run typecheck` | 检查项目源码与测试的 TypeScript 类型 |
| [`node scripts/check-doc-links.mjs`](../../scripts/check-doc-links.mjs) | 核对四个文档根目录中的本地行内链接、标题锚点和行号引用，错误返回非零退出码 |
| [`node scripts/build-type-dependencies.mjs`](../../scripts/build-type-dependencies.mjs) | 将工作树中的类型声明及静态依赖导出为 `artifacts/full-type-dependencies.json`，按实际源码目录分组 |

## 规则配置

ESLint 的 classic `complexity` 在超过 10 时发出警告。`project/complexity-limit` 复用同一规则，在超过 20 时报错。检查覆盖契约、共享服务、DSH 生产源码与 lint 工具。

[上限规则](<../../tooling/lint/complexity.mjs>)按相对文件路径和稳定函数身份读取[豁免清单](<../../tooling/lint/complexity-allowances.json>)。函数身份包含所属类、外层函数或调用位置。当前清单为空。
