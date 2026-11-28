import { describe, expect, it } from "vitest";
import { validateTaskAcceptanceResourcesInput } from "../../src/infrastructure/simulation/task-resource-input.js";
import { createAcceptanceResourcesFixture } from "../fixtures/acceptance-resources.js";

function fixture() {
  const resources = createAcceptanceResourcesFixture();
  const project = resources.projects[0];
  const model = resources.models[0];
  if (!project || !model) throw new Error("资源夹具为空。");
  return { resources, project, model };
}

describe("受理资源输入边界", () => {
  it("完整资源包通过且保留输入内容", () => {
    const { resources } = fixture();
    const before = structuredClone(resources);
    expect(validateTaskAcceptanceResourcesInput(resources)).toEqual({ valid: true, value: resources });
    expect(resources).toEqual(before);
  });

  it("先拒绝结构错误，不尝试解释项目内容", () => {
    const result = validateTaskAcceptanceResourcesInput({ schema_version: 1, projects: [{ content: null }], models: [], batches: [] });
    expect(result.valid).toBe(false);
    if (result.valid) throw new Error("非法结构未被拒绝。");
    expect(result.issues).toContainEqual(expect.objectContaining({ path: "/projects/0/content", code: "type" }));
    expect(result).not.toHaveProperty("value");
  });

  it("读取项目内容时沿用项目记录中的摘要", () => {
    const { resources, project } = fixture();
    project.content.name = "新名称";
    expect(validateTaskAcceptanceResourcesInput(resources)).toEqual({ valid: true, value: resources });
  });

  it("每个显式项目均检查摘要字段格式", () => {
    const { resources, project } = fixture();
    resources.projects.push(structuredClone(project));
    resources.projects.forEach((item) => { item.content_hash = "x".repeat(64); });
    const result = validateTaskAcceptanceResourcesInput(resources);
    if (result.valid) throw new Error("错误哈希未被拒绝。");
    expect(result.issues.map((issue) => issue.path)).toEqual(["/projects/0/content_hash", "/projects/1/content_hash"]);
  });

  it.each(["surrogate", "oversized", "symbol", "prototype"])("整体编码拒绝%s并保留根错误", (kind) => {
    const { resources, project, model } = fixture();
    project.content_hash = "0".repeat(64);
    if (kind === "surrogate") model.name = "\ud800";
    if (kind === "oversized") model.name = "x".repeat(1_048_576);
    const value = kind === "symbol" ? { ...resources, [Symbol("extra")]: true }
      : kind === "prototype" ? Object.assign(new Date(0), resources) : resources;
    const result = validateTaskAcceptanceResourcesInput(value);
    expect(result).toEqual({ valid: false, issues: [{
      path: "", code: "INVALID_CONFIGURATION", message: "受理资源包无法按规范编码。",
    }] });
  });
});
