import { randomUUID } from "node:crypto";
import { expect, it } from "vitest";
import { ClientPurpose } from "../../../contracts/src/common.js";
import { NativeOperation } from "../../../contracts/src/device.js";
import { FactDraftSchema } from "../../../contracts/src/device-observation.js";
import { JournalEventType } from "../../../contracts/src/journal-schema.js";
import { ObservationKind } from "../../../contracts/src/journal.js";
import { createValidator } from "../../../contracts/src/validation.js";
import { FrameKind } from "../../src/ports/device.js";
import { decodeNativeResult } from "../../src/infrastructure/device/native-result.js";
import type { DurableFact } from "../../src/infrastructure/persistence/business-commit-state.js";
import { readCalibrationAttempts } from "../../src/infrastructure/persistence/calibration-journal.js";
import { currentCalibrationCase } from "../../src/infrastructure/runtime/field-calibration-case.js";

it("重放 HOME 原号证据，仅关联同实例同代次的首次终态", () => {
  const instance = randomUUID(), generation = randomUUID(), operation = randomUUID(), request = randomUUID(), hash = "0".repeat(64);
  const validate = createValidator(FactDraftSchema);
  let seq = 0;
  function fact(input: unknown): DurableFact {
    const checked = validate(input);
    if (!checked.valid) throw new Error(JSON.stringify(checked));
    return { draft: checked.value, service_instance_id: instance, receipt: { record_seq: ++seq, record_hash: hash, segment_id: randomUUID(), event_id: randomUUID(), storage_epoch: 1 } };
  }
  const correlation = { purpose: ClientPurpose.Management, request_id: request, operation_id: operation };
  const intent = fact({ event_type: JournalEventType.SendIntent, correlation, payload: { operation_id: operation, unit_id: null, frame: "HOME",
    communication_generation: generation, pico_request_id: 41, command: { operation: NativeOperation.Home, params: { group: "Z", speed_raw: 200, timeout_ms: 1000 } },
    resources: [], member_effects: [], reservation_commit_ids: [], target_operation_id: null, snapshot_refs: { config_hash: hash, layout_hash: hash, calibration_hash: hash } } });
  function result(g: string, at: string, alarm: number) {
    const observed = randomUUID();
    const data = `NONE,N,SW;41,HOME,TERMINAL,FAILED;BOARD_FAULT,P,BOARD,8,NONE,?,NONE,?,UNKNOWN,?,H1,BOARD_FAULT,Z,SEARCH,123,4,?,?,?,?,?,1,1,1,0,0,1,1,1,0,0,2,0,1,${alarm},-100`;
    const decoded = decodeNativeResult(NativeOperation.Result, { kind: FrameKind.R, id: 42, code: "OK", data });
    if (!decoded.ok) throw new Error(decoded.code);
    return fact({ event_type: JournalEventType.DeviceObservation, correlation: { purpose: ClientPurpose.Management, operation_id: observed }, payload: {
      fact_key: observed, operation_id: observed, originating_service_instance_id: instance, originating_communication_generation: g,
      observed_communication_generation: g, pico_request_id: 42, observed_at: at, evidence_id: randomUUID(),
      observation: { kind: ObservationKind.Terminal, result: decoded.result } } });
  }
  const at = "2026-11-27T08:00:00.000Z";
  const facts = [intent, result(randomUUID(), at, 2)];
  expect(currentCalibrationCase(readCalibrationAttempts(facts), [])).not.toHaveProperty("first_home_fault");
  facts.push(result(generation, at, 3), result(generation, "2026-11-27T09:00:00.000Z", 0));
  const incident = currentCalibrationCase(readCalibrationAttempts(facts), []);
  expect(incident?.first_home_fault).toMatchObject({ pico_id: 41, observed_at: at, sample: { elapsed_ms: 123, channel: 4,
    channels: [{}, {}, {}, { driver_error: 3, pulse_count: -100 }] } });
});
