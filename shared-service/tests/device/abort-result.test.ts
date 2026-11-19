import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import { NativeOperation } from "../../../contracts/src/device.js";
import { ObservationKind } from "../../../contracts/src/journal.js";
import { JournalEventType } from "../../../contracts/src/journal-schema.js";
import { decodeNativeCommandResult } from "../../src/infrastructure/device/native-result.js";
import { createDeviceJournalCodec } from "../../src/infrastructure/persistence/device-journal-codec.js";
import { GENESIS_HASH } from "../../src/infrastructure/persistence/journal-codec.js";
import { FrameKind } from "../../src/ports/device.js";

function decode(requested: number, executed: number, original: string, target_id = 5) {
  return decodeNativeCommandResult({ operation: NativeOperation.Abort, params: { target_id } }, {
    kind: FrameKind.R, id: 6, code: "OK",
    data: `NONE,F,BOARD,5,8,IDLE,SYRINGE,7,CONFIRMED,NOT_SENT,${requested},${executed},TERMINAL,${original}`,
  });
}

describe("ABORT 结果", () => {
  it.each([
    [100, 40, "ABORTED;NONE,P,BOARD,7,100,100,40"],
    [-100, -40, "ABORTED;NONE,P,BOARD,7,-100,-100,-40"],
    [100, 100, "OK;NONE,F,BOARD,7,100,100,100"],
  ] as const)("保留原 PMOVE 的执行量 %s / %s", (requested, executed, original) => {
    expect(decode(requested, executed, original)).toMatchObject({ ok: true, result: { operation: "ABORT", payload: {
      target_id: 5, requested_steps: requested, executed_steps: executed, target_data: { payload: { board_delta: executed } },
    } } });
  });

  it("拒绝回显目标不符和两份确认量不一致的结果", () => {
    const original = "ABORTED;NONE,P,BOARD,7,100,100,40";
    expect(decode(100, 40, original, 4)).toEqual({ ok: false, code: "BAD_RESULT" });
    expect(decode(100, 41, original)).toEqual({ ok: false, code: "BAD_RESULT" });
  });

  it.each([
    ["OK", "NONE,F,BOARD,5,8,IDLE,SYRINGE,7,NOT_SENT,CONFIRMED,100,40,TERMINAL,ABORTED;NONE,P,BOARD,7,100,100,40"],
    ["FAILED", "HALT_INTERVENED,P,BOARD,5,8,FAULT,SYRINGE,7,CONFIRMED,CONFIRMED,100,?,TERMINAL,UNKNOWN;HALT_REQUESTED,U,UNKNOWN,7,100,100,?"],
  ])("将直接和读回的 %s 终态保存为独立日志事实", (code, data) => {
    const direct = decodeNativeCommandResult({ operation: NativeOperation.Abort, params: { target_id: 5 } },
      { kind: FrameKind.R, id: 6, code, data });
    const command = { operation: NativeOperation.Result, params: { target_id: 6 } } as const;
    const frame = { kind: FrameKind.R, id: 7, code: "OK", data: `NONE,N,SW;6,ABORT,TERMINAL,${code};${data}` };
    const queried = decodeNativeCommandResult(command, frame);
    if (!direct.ok || !queried.ok) throw new Error("Expected direct and queried ABORT results.");
    expect(decodeNativeCommandResult({ ...command, params: { target_id: 8 } }, frame)).toEqual({ ok: false, code: "BAD_RESULT" });
    const { operation: _operation, result_code, ...original_data } = direct.result;
    expect(queried.result).toMatchObject({ payload: { target_id: 6, operation: NativeOperation.Abort, result_code, original_data } });

    const codec = createDeviceJournalCodec(), service_instance_id = randomUUID(), segment_id = randomUUID();
    const generation = randomUUID(), when = "2026-01-01T00:00:00.000Z";
    let boundary = { record_seq: 0, record_hash: GENESIS_HASH };
    for (const [pico_request_id, result] of [[6, direct.result], [7, queried.result]] as const) {
      const operation_id = randomUUID(), observation = { kind: ObservationKind.Terminal, result };
      const draft = { event_type: JournalEventType.DeviceObservation, correlation: { operation_id, communication_generation: generation, pico_request_id },
        payload: { fact_key: `test/${pico_request_id}`, operation_id, originating_service_instance_id: service_instance_id,
          originating_communication_generation: generation, observed_communication_generation: generation, pico_request_id,
          observed_at: when, evidence_id: randomUUID(), observation } };
      const { bytes } = codec.encode(draft, { record_seq: boundary.record_seq + 1, prev_record_hash: boundary.record_hash,
        event_id: randomUUID(), recorded_at: when, service_instance_id, segment_id });
      const record = codec.verifyLine(bytes, boundary);
      expect(record.payload).toEqual(draft.payload);
      boundary = record;
    }
  });
});
