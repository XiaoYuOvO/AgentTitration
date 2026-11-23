import { relative } from "node:path";
import { ESLint } from "../tooling/lint/complexity.mjs";
import allowances from "../tooling/lint/complexity-allowances.json" with { type: "json" };

const eslint = new ESLint({ errorOnUnmatchedPattern: false });
const results = await eslint.lintFiles(["contracts/src/**/*.ts", "shared-service/src/**/*.ts", "dsh/src/**/*.{ts,tsx}", "dsh/bundle/**/*.ts",
  "tooling/lint/*.mjs", "scripts/lint-complexity.mjs", "eslint.config.mjs"]);
const checked = new Set(results.map(result => relative(process.cwd(), result.filePath).replaceAll("\\", "/")));
for (const path of Object.keys(allowances)) {
  if (!checked.has(path)) throw new Error(`Remove complexity allowance for unchecked file: ${path}`);
}
const formatter = await eslint.loadFormatter("stylish");
process.stdout.write(formatter.format(results));
if (results.some(result => result.errorCount > 0)) process.exitCode = 1;
