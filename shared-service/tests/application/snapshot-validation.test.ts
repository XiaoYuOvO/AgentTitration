import { SimulationSnapshotVariant } from "../../src/infrastructure/simulation/snapshot-fixture.js";
import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import type { SimulationSnapshot } from "../../../contracts/src/simulation-snapshot.js";
import { SnapshotValidationIssuesSchema, createDefaultPlanLimits } from "../../../contracts/src/snapshot-validation.js";
import { createValidator } from "../../../contracts/src/validation.js";
import { validateSimulationSnapshot } from "../../src/domain/simulation-snapshot-validation.js";
import { canonicalJson } from "../../src/infrastructure/persistence/canonical-json.js";
import { createSimulationSnapshot, hasValidSimulationSnapshotHash } from "../../src/infrastructure/simulation/snapshot-fixture.js";
import { validateSimulationSnapshotInput } from "../../src/infrastructure/simulation/snapshot-validation.js";

const validateIssues = createValidator(SnapshotValidationIssuesSchema);
const missingId = "00000000-0000-4000-8000-000000000999";

function rehash(snapshot: SimulationSnapshot): SimulationSnapshot {
  const content = Object.fromEntries(Object.entries(snapshot).filter(([key]) => key !== "content_hash"));
  return { ...snapshot, content_hash: createHash("sha256").update(canonicalJson(content), "utf8").digest("hex") };
}

describe("模拟快照的结构、哈希与语义检查", () => {
  it.each([SimulationSnapshotVariant.Manual, SimulationSnapshotVariant.NoReference, SimulationSnapshotVariant.LargeTarget] as const)("接受 %s 冻结夹具并保留原值", (variant) => {
    const snapshot = createSimulationSnapshot(variant);
    const before = canonicalJson(snapshot);
    expect(validateSimulationSnapshotInput(snapshot)).toEqual({ valid: true, value: snapshot });
    const result = validateSimulationSnapshotInput(snapshot);
    if (!result.valid) throw new Error("正式夹具校验失败。");
    expect(result.value).toBe(snapshot);
    expect(canonicalJson(snapshot)).toBe(before);
    expect(Object.isFrozen(snapshot)).toBe(true);
    expect(Object.isFrozen(snapshot.resource_profiles.X)).toBe(true);
  });

  it("结构错误先于哈希与语义错误返回", () => {
    const snapshot = createSimulationSnapshot();
    const result = validateSimulationSnapshotInput({
      ...snapshot, content_hash: "0".repeat(64),
      bindings: { ...snapshot.bindings, water_pump: missingId }, extra: true,
    });
    if (result.valid) throw new Error("未知字段应被拒绝。");
    expect(result.issues).toContainEqual(expect.objectContaining({ path: "/extra", code: "additionalProperties" }));
    expect(result.issues.some((issue) => issue.code === "INVALID_HASH" || issue.code === "INVALID_REFERENCE")).toBe(false);
  });

  it("哈希不一致时先报告哈希错误", () => {
    const snapshot = createSimulationSnapshot();
    const invalid = { ...snapshot, bindings: { ...snapshot.bindings, water_pump: missingId } };
    expect(validateSimulationSnapshotInput(invalid)).toEqual({
      valid: false, issues: [{ path: "/content_hash", code: "INVALID_HASH", message: "模拟快照内容与哈希不一致。" }],
    });
  });

  it("未配对 Unicode 代理项返回哈希错误而不抛出", () => {
    const snapshot = createSimulationSnapshot();
    const input = {
      ...snapshot,
      calibrations: {
        ...snapshot.calibrations,
        SYRINGE: { ...snapshot.calibrations.SYRINGE, basis: String.fromCharCode(0xd800) },
      },
    };
    expect(validateSimulationSnapshotInput(input)).toEqual({
      valid: false, issues: [{ path: "/content_hash", code: "INVALID_HASH", message: "模拟快照内容无法按规范编码。" }],
    });
  });

  it("超过权威编码字节上限时返回哈希错误", () => {
    const snapshot = createSimulationSnapshot();
    const source = snapshot.sources[0];
    if (!source) throw new Error("夹具来源缺失。");
    const input = { ...snapshot, sources: Array.from({ length: 10_000 }, () => source) };
    expect(validateSimulationSnapshotInput(input)).toEqual({
      valid: false, issues: [{ path: "/content_hash", code: "INVALID_HASH", message: "模拟快照内容无法按规范编码。" }],
    });
  });

  it("内容重新计算哈希后仍拒绝悬空引用", () => {
    const snapshot = createSimulationSnapshot();
    const invalid = rehash({ ...snapshot, bindings: { ...snapshot.bindings, water_pump: missingId } });
    expect(hasValidSimulationSnapshotHash(invalid)).toBe(true);
    const result = validateSimulationSnapshotInput(invalid);
    if (result.valid) throw new Error("悬空来源应被拒绝。");
    expect(result.issues).toContainEqual(expect.objectContaining({ path: "/bindings/water_pump", code: "INVALID_REFERENCE" }));
    expect(validateIssues(result.issues).valid).toBe(true);
  });

  it("领域检查独立于哈希，并汇总布局与资源错误", () => {
    const snapshot = createSimulationSnapshot();
    const invalid = {
      ...snapshot, content_hash: "0".repeat(64),
      bindings: { ...snapshot.bindings, uv_pump: missingId },
      resource_profiles: { ...snapshot.resource_profiles, X: { ...snapshot.resource_profiles.X, speed_raw: 0 } },
    };
    const first = validateSimulationSnapshot(invalid);
    expect(first).toContainEqual(expect.objectContaining({ path: "/bindings/uv_pump", code: "INVALID_REFERENCE" }));
    expect(first).toContainEqual(expect.objectContaining({ path: "/resource_profiles/X/speed_raw", code: "OUT_OF_RANGE" }));
    expect(validateIssues(first).valid).toBe(true);
    const second = validateSimulationSnapshot(invalid);
    expect(second).toEqual(first);
    expect(second).not.toBe(first);
    expect(validateSimulationSnapshot({ ...snapshot, content_hash: "0".repeat(64) })).toEqual([]);
  });

  it("组合入口使用显式配置上限，保持输入不变", () => {
    const snapshot = createSimulationSnapshot();
    const before = canonicalJson(snapshot);
    const result = validateSimulationSnapshotInput(snapshot, { ...createDefaultPlanLimits(), max_count: 1 });
    if (result.valid) throw new Error("超过配置份数上限应被拒绝。");
    expect(result.issues).toContainEqual(expect.objectContaining({ path: "/actions/dropwise_portions", code: "OUT_OF_RANGE" }));
    expect(canonicalJson(snapshot)).toBe(before);
  });
});
