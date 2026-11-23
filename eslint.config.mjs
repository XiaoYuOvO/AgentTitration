import { parser, cappedComplexity } from "./tooling/lint/complexity.mjs";
import allowances from "./tooling/lint/complexity-allowances.json" with { type: "json" };

export default [{
  ignores: ["**/node_modules/**", "dist/**", ".agent-worktrees/**", ".agent-state/**"],
}, {
  files: ["contracts/src/**/*.ts", "shared-service/src/**/*.ts", "dsh/src/**/*.{ts,tsx}", "dsh/bundle/**/*.ts", "tooling/lint/*.mjs", "scripts/lint-complexity.mjs", "eslint.config.mjs"],
  languageOptions: { parser, ecmaVersion: "latest", sourceType: "module" },
  plugins: { project: { rules: { "complexity-limit": cappedComplexity(allowances) } } },
  rules: {
    complexity: ["warn", { max: 10, variant: "classic" }],
    "project/complexity-limit": ["error", { max: 20, variant: "classic" }],
  },
}];
