import { describe, expect, it } from "vitest";
import { ResourceConfigurationSchema } from "../../contracts/src/simulation-snapshot.js";
import { createValidator } from "../../contracts/src/validation.js";

const resource = {
  board: "B1", channels: [0, 1], direction: -1,
  logic_to_steps: { numerator: "4966125", denominator: "1000" },
  min_position: -1_000_000, max_position: 1_000_000, max_delta: 1_000_000,
  min_speed: 1, max_speed: 10_000, speed_raw: 500, operation_timeout_ms: 60_000,
  ref_kind: "MANUAL", home_group: null,
  capabilities: { motion: true, manual_reference: true, home: false, abort: true, stop_feedback: true, counter: true },
};
const validate = createValidator(ResourceConfigurationSchema);

describe("模拟资源固定配置", () => {
  it("保存双X通道、完整比例和独立能力，按板限制通道", () => {
    expect(validate(resource).valid).toBe(true);
    expect(validate({ ...resource, board: "B2", channels: [4] }).valid).toBe(true);
    expect(validate({ ...resource, channels: [4] }).valid).toBe(false);
    expect(validate({ ...resource, channels: [0, 0] }).valid).toBe(false);
    expect(validate({ ...resource, channels: [] }).valid).toBe(false);
  });

  it("拒绝零方向、非正比例和未知能力字段", () => {
    expect(validate({ ...resource, direction: 0 }).valid).toBe(false);
    expect(validate({ ...resource, logic_to_steps: { numerator: "0", denominator: "1" } }).valid).toBe(false);
    expect(validate({ ...resource, logic_to_steps: { numerator: "1", denominator: "1\n" } }).valid).toBe(false);
    expect(validate({ ...resource, capabilities: { ...resource.capabilities, measured: true } }).valid).toBe(false);
  });
});
