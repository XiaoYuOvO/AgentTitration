import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve, dirname } from "node:path";
import { API } from "typescript/unstable/sync";
import { afterAll, describe, expect, it } from "vitest";
import { inspectErrorBoundaries } from "../../scripts/error-boundary-lint.mjs";

const directory = mkdtempSync(join(tmpdir(), "agent-titration-error-lint-"));
writeFileSync(join(directory, "tsconfig.json"), JSON.stringify({ compilerOptions: { target: "ES2023", strict: true, types: [] }, include: ["*.ts"] }));
const cases = {
  finite: 'enum Code { Known = "KNOWN" }; function reject(code: Code): void { void code; }',
  widened: 'function reject(code: string): void { void code; }',
  union: 'enum A { Known = "KNOWN" }; enum B { Other = "OTHER" }; type Result = { code: A | B };',
  disguised: 'enum Code { Known = "KNOWN" }; function reject(code: Code | string): void { void code; }',
  raw: 'type ApiError = { code: string };',
  unknown: 'type NewInternalError = { code: string };',
  literal: 'export const failure = { code: "KNOWN" };',
  phase: 'export function failure(phase: string): void { void phase; }',
  generic: 'export function failure<P extends string>(phase: P): void { void phase; }',
  unconstrained: 'export function failure<C>(code: C): void { void code; }',
  schema: 'declare const Type: { String(): { static: string } }; export const NewErrorSchema = { code: Type.String() };',
  rawSchema: 'declare const Type: { String(): { static: string } }; export const ApiErrorSchema = { code: Type.String() };',
  mixedArgument: 'declare function candidateError(phase: number, code: string): void; candidateError(0, "KNOWN");',
  mixedMember: 'enum Code { Known = "KNOWN" }; declare function candidateError(phase: number, code: string): void; candidateError(0, Code.Known);',
  mixedAlias: 'declare function candidateError(phase: number, code: string): void; const value = "KNOWN"; candidateError(0, value);',
  unlistedReason: 'export function createFileSessionBackend() { const invalidate = (reason: string): void => { void reason; }; invalidate("读取失败。"); }',
  broad: 'enum Code { Known = "KNOWN" }; export type Failure = { code: Code | {} };',
  boxed: 'enum Code { Known = "KNOWN" }; export type Failure = { code: Code | String };',
  record: 'export type Failure = Record<"code", string>;',
  inherited: 'type ApiError = { code: string }; export type Failure = ApiError;',
  spreadSchema: 'declare const Type: { Object(input: object): { static: Record<"code", string> } }; declare const ApiErrorSchema: { properties: object }; export const DerivedSchema = Type.Object({ ...ApiErrorSchema.properties });',
  objectCode: 'declare function candidateError(phase: number, code: string): void; const codes = { Timeout: "KNOWN" } as const; candidateError(0, codes.Timeout);',
  importedCode: 'import { value } from "./imported-value.js"; declare function candidateError(phase: number, code: string): void; candidateError(0, value);',
  structured: 'enum Kind { Read = "read" }; export type Request = { operation: { kind: Kind } }; export function enqueue(operation: () => Promise<void>): void { void operation; }',
  newModel: 'enum Code { Known = "KNOWN" }; export type NewFailure = { code: Code; phase: string; reason: string };',
  json: 'export const value: Readonly<Record<string, unknown>> = { code: "sample", phase: "text" };',
  annotatedObjectCode: 'declare function candidateError(phase: number, code: string): void; const codes: { Timeout: string } = { Timeout: "KNOWN" }; candidateError(0, codes.Timeout);',
  nullableStructured: 'enum Kind { Read = "read" }; export type Request = { operation?: { kind: Kind } | null }; export function enqueue(operation: (() => Promise<void>) | null): void { void operation; }',
  composedModel: 'enum Code { Known = "KNOWN" }; type Head = { code: Code }; export type Result = Head & { phase: string; reason: string };',
  closedGeneric: 'enum Phase { Read = "read" }; export function failure<P extends Phase>(phase: P): void { void phase; }',
  driver: 'export type PreparedServiceTask = { drive: () => Promise<string | null> };',
  blocked: 'export class ServiceApplication { private blocked = new Map<string, string>(); }',
  closedBlocked: 'enum Code { Known = "KNOWN" }; export class ServiceApplication { private blocked = new Map<string, Code>(); }',
  closedDriver: 'enum Code { Known = "KNOWN" }; export type PreparedServiceTask = { drive: () => Promise<Code | null> };',
};
writeFileSync(join(directory, "imported-value.ts"), 'export const value: string = "KNOWN";');
for (const [name, text] of Object.entries(cases)) writeFileSync(join(directory, `${name}.ts`), `export {};\n${text}`);
const api = new API({ cwd: directory });
const snapshot = api.updateSnapshot({ openFiles: Object.keys(cases).map(name => join(directory, `${name}.ts`)) });
function inspect(name: keyof typeof cases, path = "shared-service/src/probe.ts"): string[] {
  const absolute = join(directory, `${name}.ts`);
  const project = snapshot.getDefaultProjectForFile(absolute);
  const source = project?.program.getSourceFile(absolute);
  if (!project || !source) throw new Error("缺少规则测试的类型上下文。");
  return inspectErrorBoundaries(source, project.checker, path);
}
afterAll(() => {
  snapshot.dispose(); api.close();
  if (dirname(resolve(directory)) !== resolve(tmpdir()) || !directory.includes("agent-titration-error-lint-")) throw new Error("临时目录位置无效。");
  rmSync(directory, { recursive: true, force: true });
});

describe("错误产生点与开放边界检查", () => {
  it("拒绝内部参数放宽及 Enum|string 伪收窄", () => {
    expect(inspect("widened")).toHaveLength(1);
    expect(inspect("disguised")).toHaveLength(1);
    expect(inspect("unconstrained")).toHaveLength(1);
    expect(inspect("broad")).toHaveLength(1);
    expect(inspect("boxed")).toHaveLength(1);
    expect(inspect("finite")).toEqual([]);
    expect(inspect("union")).toEqual([]);
  });
  it("开放许可精确匹配声明，不自动放过同文件的新错误", () => {
    expect(inspect("raw", "contracts/src/runtime.ts")).toEqual([]);
    expect(inspect("unknown", "contracts/src/runtime.ts")).toHaveLength(1);
    expect(inspect("raw")).toHaveLength(1);
    expect(inspect("rawSchema", "contracts/src/runtime.ts")).toEqual([]);
    expect(inspect("schema", "contracts/src/runtime.ts")).toHaveLength(1);
    expect(inspect("record")).toHaveLength(1);
    expect(inspect("inherited", "contracts/src/runtime.ts")).toHaveLength(1);
    expect(inspect("spreadSchema", "contracts/src/runtime.ts")).toHaveLength(1);
  });
  it("开放载体不允许产生点直接写固定裸错误码", () => {
    expect(inspect("literal", "contracts/src/runtime.ts")).toHaveLength(1);
    const path = "shared-service/src/infrastructure/persistence/file-verification.ts";
    expect(inspect("mixedArgument", path)).toHaveLength(1);
    expect(inspect("mixedMember", path)).toEqual([]);
    expect(inspect("mixedAlias", path)).toHaveLength(1);
    expect(inspect("objectCode", path)).toHaveLength(1);
    expect(inspect("annotatedObjectCode", path)).toHaveLength(1);
    expect(inspect("importedCode", path)).toHaveLength(1);
    expect(inspect("unlistedReason", "shared-service/src/infrastructure/platform/file-session-backend.ts")).toHaveLength(2);
  });
  it("故障阶段的泛型约束也必须保持有限", () => {
    const path = "shared-service/src/infrastructure/platform/probe.ts";
    expect(inspect("phase", path)).toHaveLength(1);
    expect(inspect("generic", path)).toHaveLength(1);
    expect(inspect("closedGeneric", path)).toEqual([]);
    expect(inspect("structured", path)).toEqual([]);
    expect(inspect("nullableStructured", path)).toEqual([]);
    expect(inspect("composedModel", "shared-service/src/infrastructure/device/new-fault.ts")).toHaveLength(2);
    expect(inspect("newModel", "shared-service/src/infrastructure/device/new-fault.ts")).toHaveLength(2);
    expect(inspect("json", path)).toEqual([]);
  });
  it("检查驱动返回值和阻塞表值，不受 Map 字符串身份键影响", () => {
    expect(inspect("driver", "shared-service/src/application/service-task-drivers.ts")).toHaveLength(1);
    expect(inspect("blocked", "shared-service/src/application/service-application.ts")).toHaveLength(1);
    expect(inspect("closedDriver", "shared-service/src/application/service-task-drivers.ts")).toEqual([]);
    expect(inspect("closedBlocked", "shared-service/src/application/service-application.ts")).toEqual([]);
  });
  it("测试格式文本沿用独立检查范围", () => {
    expect(inspect("literal", "shared-service/tests/probe.test.ts")).toEqual([]);
  });
});
