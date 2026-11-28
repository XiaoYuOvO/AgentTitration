import { describe, expect, it } from "vitest";
import { VisionProjectLedger } from "../src/infrastructure/persistence/vision-project-ledger.js";
import { createAcceptanceResourcesFixture } from "./fixtures/acceptance-resources.js";
import { projectContentHash } from "../src/infrastructure/persistence/vision-project-journal.js";

describe("视觉项目版本维护基线", () => {
  const fixed = createAcceptanceResourcesFixture().projects[0]!;
  const parent = { version: 1, content_hash: fixed.content_hash };
  const content = { ...fixed.content, name: "修订" };
  const revision = { ...fixed, vision_project_version: 2, content_hash: projectContentHash(content), content };
  it("保留日志创建的首版、父版本及全部已提交内容", () => {
    const state = new VisionProjectLedger();
    state.publish(fixed);
    state.publish(revision, parent);
    const restored = VisionProjectLedger.restore(state.checkpoint());
    expect(restored.matchesBaseline([])).toBe(true);
    expect(restored.read()).toEqual([fixed, revision]);
    expect(restored.accepts(revision, parent)).toBe(false);
    expect(restored.matchesBaseline([fixed])).toBe(false);
    const tampered = structuredClone(state.checkpoint());
    tampered[1]![1] = { ...revision, parent: { ...parent, content_hash: "1".repeat(64) } };
    expect(() => VisionProjectLedger.restore(tampered)).toThrow();
  });
  it("初始化资源作为首个日志版本的父版本，恢复时核对版本引用", () => {
    const state = new VisionProjectLedger();
    state.publish(revision, parent);
    const restored = VisionProjectLedger.restore(state.checkpoint());
    expect(restored.matchesBaseline([fixed])).toBe(true);
    expect(restored.matchesBaseline([])).toBe(false);
    expect(restored.matchesBaseline([{ ...fixed, content }])).toBe(true);
    expect(() => restored.publish({ ...revision, vision_project_version: 4 }, parent)).toThrow();
  });
});
