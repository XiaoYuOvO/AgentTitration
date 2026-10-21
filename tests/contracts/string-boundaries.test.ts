import { describe, expect, it } from "vitest";
import { DecimalInteger, NonNegativeDecimalInteger, PositiveDecimalInteger, Sha256, Timestamp, Uuid } from "../../contracts/src/common.js";
import { Identifier, SyncCommandSchema } from "../../contracts/src/device.js";
import { MemberEffectSchema } from "../../contracts/src/journal-schema.js";
import { PlanSchema } from "../../contracts/src/plan.js";
import { CredentialEntrySchema } from "../../contracts/src/runtime.js";
import { createValidator } from "../../contracts/src/validation.js";

const id = "00000000-0000-4000-8000-000000000001";
const endings = ["\n", "\r", "\r\n", "\u2028", "\u2029"];
const scalarCases = [
  [DecimalInteger, "-1"], [NonNegativeDecimalInteger, "0"], [PositiveDecimalInteger, "1"],
  [Sha256, "a".repeat(64)], [Uuid, id], [Identifier, "at-sim.1"], [Timestamp, "2026-01-01T00:00:00Z"],
] as const;

describe("规范字符串的完整边界", () => {
  it("标识、整数、哈希和时间拒绝末尾行分隔符", () => {
    for (const [schema, value] of scalarCases) {
      const validate = createValidator(schema);
      expect(validate(value).valid).toBe(true);
      for (const ending of endings) expect(validate(value + ending).valid).toBe(false);
    }
  });

  it("嵌套凭据、SYNC、管号和成员步数遵守相同边界", () => {
    const credential = createValidator(CredentialEntrySchema);
    const sync = createValidator(SyncCommandSchema);
    const plan = createValidator(PlanSchema);
    const effect = createValidator(MemberEffectSchema);
    const member = {
      member_index: 0, origin: "task", kind: "none", source_id: null, batch_id: null,
      calibration_id: null, calibration_version: null, requested_steps: "0",
      destination: { kind: "syringe" }, liquid_path_effect: "preserve",
    };
    expect(effect(member).valid).toBe(true);
    for (const ending of endings) {
      expect(credential({ token: "A".repeat(43) + ending, credential_version: 1,
        status: "active", updated_at: "2026-01-01T00:00:00Z" }).valid).toBe(false);
      expect(sync({ operation: "SYNC", params: { challenge: "a".repeat(32) + ending } }).valid).toBe(false);
      expect(plan({ move_list: [{ action: "等待", seconds: 1 }], initial_volumes_ml: { [`0${ending}`]: 0 } }).valid).toBe(false);
      expect(effect({ ...member, requested_steps: `0${ending}` }).valid).toBe(false);
    }
  });
});
