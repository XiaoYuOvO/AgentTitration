import { describe, expect, it } from "vitest";
import { NativeCommandSchema, SyncCommandSchema } from "../../contracts/src/device.js";
import { createValidator } from "../../contracts/src/validation.js";

const validate = createValidator(NativeCommandSchema);
const water = {
  operation: "PMOVE", params: {
    pump: "WATER", delta_steps: 100, speed_raw: 100,
    pump_version: 1, valve_version: 0, timeout_ms: 1_000,
  },
};
const syringe = { ...water, params: { ...water.params, pump: "SYRINGE", delta_steps: -100, valve_version: 1 } };

describe("原生参数边界", () => {
  it("HALT 严格区分活动目标和无活动版本条件", () => {
    const halt = (target_id: number, state_version: number) => ({ operation: "HALT", params: { target_id, state_version } });
    expect(validate(halt(1, 0)).valid).toBe(true);
    expect(validate(halt(0, 1)).valid).toBe(true);
    expect(validate(halt(0, 0)).valid).toBe(false);
    expect(validate(halt(1, 1)).valid).toBe(false);
    expect(validate(halt(-1, 0)).valid).toBe(false);
    expect(validate({ operation: "ABORT", params: { target_id: 0 } }).valid).toBe(false);
  });

  it("PAR 只接收两个获准成员且保留顺序", () => {
    const par = (members: unknown[]) => ({ operation: "PAR", params: { count: 2, members } });
    expect(validate(par([syringe, water])).valid).toBe(true);
    expect(validate(par([water, syringe])).valid).toBe(false);
    expect(validate(par([syringe])).valid).toBe(false);
    expect(validate(par([syringe, water, water])).valid).toBe(false);
    expect(validate(par([syringe, { ...water, params: { ...water.params, pump: "UV" } }])).valid).toBe(false);
  });

  it("独立泵允许阀版本占位零，并接收正式跨板组合", () => {
    expect(validate(water).valid).toBe(true);
    expect(validate({ ...water, params: { ...water.params, pump: "UV" } }).valid).toBe(true);
    expect(validate({ ...water, params: { ...water.params, valve_version: -1 } }).valid).toBe(false);
    const move = {
      operation: "MXY", params: {
        dx: 100, dy: 50, sx: 100, sy: 100, platform_version: 1, timeout_ms: 1_000,
      },
    };
    expect(validate({ operation: "PAR", params: { count: 2, members: [move, water] } }).valid).toBe(true);
  });

  it("SYNC 独立于普通请求，参考资源按用途校验", () => {
    const sync = { operation: "SYNC", params: { challenge: "0".repeat(32) } };
    expect(createValidator(SyncCommandSchema)(sync).valid).toBe(true);
    expect(validate(sync).valid).toBe(false);
    expect(validate({ operation: "REF", params: { resource: "PLATFORM", position_steps: 0, resource_version: 1 } }).valid).toBe(false);
    expect(validate({ operation: "PING", params: {}, id: 1 }).valid).toBe(false);
  });
});
