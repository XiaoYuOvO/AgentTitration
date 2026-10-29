import { describe, expect, it } from "vitest";
import { Type } from "@sinclair/typebox";
import { JournalEventType, MemberEffectSchema, RegisteredRecordSchema, createJournalRecordSchema } from "../../contracts/src/journal-schema.js";
import { createValidator } from "../../contracts/src/validation.js";

const id = "00000000-0000-4000-8000-000000000001";
const record = {
  schema_version: 1, record_seq: 1, event_id: id, event_type: "protocol_registered",
  recorded_at: "2026-01-01T00:00:00Z", service_instance_id: id, segment_id: id,
  correlation: { operation_id: id, pico_request_id: 1 },
  payload: {
    fact_key: `${id}/registered`, operation_id: id,
    originating_service_instance_id: id, originating_communication_generation: id,
    observed_communication_generation: id, pico_request_id: 1,
    observed_at: "2026-01-01T00:00:00Z", evidence_id: id,
  },
  prev_record_hash: "0".repeat(64), record_hash: "1".repeat(64),
};
const validate = createValidator(RegisteredRecordSchema);
const validateEffect = createValidator(MemberEffectSchema);
const noEffect = {
  member_index: 0, origin: "task", kind: "none", source_id: null, batch_id: null,
  calibration_id: null, calibration_version: null, requested_steps: "0",
  destination: { kind: "none" }, liquid_path_effect: "preserve",
};

describe("成员影响与无目的地变体", () => {
  it("无设备影响成员不携带来源、计量或液体流向", () => {
    expect(validateEffect(noEffect).valid).toBe(true);
    for (const change of [
      { source_id: id }, { batch_id: id }, { calibration_id: id }, { calibration_version: 1 },
      { requested_steps: "1" }, { destination: { kind: "syringe" } }, { liquid_path_effect: "update" },
      { destination: { kind: "none", source_id: id } },
    ]) expect(validateEffect({ ...noEffect, ...change }).valid).toBe(false);
  });

  it("其他影响保留目的地与未知元数据的独立表示", () => {
    expect(validateEffect({ ...noEffect, kind: "position", requested_steps: "-100" }).valid).toBe(true);
    expect(validateEffect({ ...noEffect, kind: "dispense", source_id: id, calibration_id: id, calibration_version: 1,
      requested_steps: "100", destination: { kind: "target", tube_id: 0 }, liquid_path_effect: "update" }).valid).toBe(true);
  });
});

describe("日志外壳与闭合 payload", () => {
  it("校验记录身份、顺序和完整哈希字段", () => {
    expect(validate(record).valid).toBe(true);
    expect(validate({ ...record, record_seq: 0 }).valid).toBe(false);
    expect(validate({ ...record, event_id: "not-a-uuid" }).valid).toBe(false);
    expect(validate({ ...record, record_hash: "bad-hash" }).valid).toBe(false);
    expect(validate({ ...record, event_type: "unregistered_event" }).valid).toBe(false);
  });

  it("拒绝日志壳、关联对象和 payload 的未知字段", () => {
    expect(validate({ ...record, token: "secret" }).valid).toBe(false);
    expect(validate({ ...record, correlation: { ...record.correlation, unexpected: true } }).valid).toBe(false);
    expect(validate({ ...record, payload: { ...record.payload, unexpected: true } }).valid).toBe(false);
    expect(validate({ ...record, payload: null }).valid).toBe(false);
  });

  it("校验器工厂要求明确的闭合对象", () => {
    expect(() => createJournalRecordSchema(JournalEventType.ProtocolRegistered, Type.Object({}))).toThrow();
    const schema = createJournalRecordSchema(JournalEventType.ProtocolRegistered, Type.Object({ value: Type.Literal(1) }, { additionalProperties: false }));
    const custom = createValidator(schema);
    expect(custom({ ...record, payload: { value: 1 } }).valid).toBe(true);
    expect(custom({ ...record, payload: { value: 1, ignored: 2 } }).valid).toBe(false);
  });
});
