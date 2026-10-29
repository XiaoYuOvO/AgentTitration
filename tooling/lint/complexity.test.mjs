import assert from "node:assert/strict";
import { test } from "node:test";
import { resolve } from "node:path";
import { ESLint, cappedComplexity, parser } from "./complexity.mjs";

const path = "shared-service/src/complexity-probe.ts";
function code(name, count) {
  return `function ${name}(x: boolean) { ${"if (x) {} ".repeat(count - 1)} }`;
}
async function messages(text, allowances = {}) {
  const eslint = new ESLint({ overrideConfigFile: true, overrideConfig: [{
    files: ["**/*.ts"], languageOptions: { parser },
    plugins: { project: { rules: { limit: cappedComplexity(allowances) } } },
    rules: { complexity: ["warn", { max: 10 }], "project/limit": ["error", { max: 20 }] },
  }] });
  const [result] = await eslint.lintText(text, { filePath: resolve(path) });
  return result.messages;
}
test("复杂度 10 通过，11/20 警告，21 同时报错", async () => {
  for (const count of [10, 11, 20, 21]) {
    const result = await messages(code("probe", count));
    assert.equal(result.filter(message => message.severity === 1).length, Number(count > 10));
    assert.equal(result.filter(message => message.severity === 2).length, Number(count > 20));
  }
});
test("存量许可按函数匹配，增长及同文件新函数仍报错", async () => {
  const allowances = { [path]: { legacy: { max: 22, reason: "存量暂缓。" } } };
  assert.equal((await messages(code("legacy", 22), allowances)).filter(message => message.severity === 2).length, 0);
  assert.equal((await messages(code("legacy", 23), allowances)).filter(message => message.severity === 2).length, 1);
  const result = await messages(code("legacy", 22) + code("added", 21), allowances);
  assert.equal(result.filter(message => message.severity === 2).length, 1);
});
test("失效许可和重名歧义要求清理", async () => {
  const allowances = { [path]: { legacy: { max: 22, reason: "存量暂缓。" } } };
  const reduced = await messages(code("legacy", 20), allowances);
  assert.ok(reduced.some(message => message.messageId === "stale"));
  const duplicate = await messages(`{ ${code("legacy", 22)} } { ${code("legacy", 22)} }`, allowances);
  assert.ok(duplicate.some(message => message.messageId === "duplicate"));
});
test("原型属性名不能充当存量许可", async () => {
  for (const name of ["toString", "constructor", "valueOf"]) {
    const result = await messages(code(name, 21));
    assert.equal(result.filter(message => message.severity === 2).length, 1);
  }
});
test("原生枚举、泛型、可选链和 TSX 可由隔离 parser 解析", async () => {
  const result = await messages("enum Kind { Uv = 'uv' }; function probe<T>(x?: { value: T }) { return x?.value ?? null; }");
  assert.deepEqual(result, []);
  const eslint = new ESLint({ overrideConfigFile: true, overrideConfig: [{ files: ["**/*.tsx"], languageOptions: { parser } }] });
  const [tsx] = await eslint.lintText("export const Panel = <T,>(props: {value: T}) => <span>{String(props.value)}</span>;", { filePath: "dsh/src/client/probe.tsx" });
  assert.equal(tsx.errorCount, 0);
});
