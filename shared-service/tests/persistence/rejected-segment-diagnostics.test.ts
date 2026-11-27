import { randomUUID } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import { NativeOperation } from "../../../contracts/src/device.js";
import { TerminalCode } from "../../../contracts/src/device-results.js";
import { ObservationKind } from "../../../contracts/src/journal.js";
import { DiagnosticView } from "../../../contracts/src/storage-fault-diagnostics.js";
import { SegmentValidationPhase } from "../../../contracts/src/segment-validation.js";
import { ManagementDiagnosticsSchema } from "../../../contracts/src/management-incidents.js";
import { createValidator } from "../../../contracts/src/validation.js";
import { PumpContextError, PumpContextErrorCode } from "../../src/application/actions/transfer/index.js";
import { TitrationSegmentExecutor } from "../../src/application/tasks/titration/titration-segment-executor.js";
import { formatManagementDiagnostics } from "../../src/cli-diagnostics.js";
import { decodeNativeResult } from "../../src/infrastructure/device/native-result.js";
import { storageDiagnostics } from "../../src/infrastructure/runtime/storage-fault-diagnostics.js";
import { FrameKind } from "../../src/ports/device.js";
import { titrationSegmentRuntime } from "../fixtures/titration-segment-runtime.js";

describe("滴定段拒绝的公开诊断", () => {
  it.each([new PumpContextError(PumpContextErrorCode.InvalidFact), new Error("private-credential invalid_fact")])(
    "保留原有权威边界、首拒阶段及未落盘泵回执，只公开已知原因", async failure => {
      const env = await titrationSegmentRuntime(false), run = env.request();
      try {
        const settle = env.writer.settleTitrationSegmentBatch.bind(env.writer);
        vi.spyOn(env.writer, "settleTitrationSegmentBatch").mockImplementationOnce((session, id, input) =>
          settle(session, id, { ...input, buildSettle: () => { throw failure; } }));
        await new TitrationSegmentExecutor(env.options).execute(env.session, env.binding_id, run);
        expect(env.writer.readTitrationSegment(run.request.request_id)?.settle).toBeNull();
        const generation = randomUUID(), observed_at = new Date().toISOString();
        const target = "NONE,N,SW,554,-186,0,0";
        const frames = [
          [NativeOperation.PumpMove, 1134, TerminalCode.Aborted, target],
          [NativeOperation.Abort, 1135, TerminalCode.Ok, "NONE,F,BOARD,1134,1219,IDLE,SYRINGE,554,NOT_SENT,CONFIRMED,-186,0,TERMINAL,ABORTED;" + target],
        ] as const;
        for (const [operation, id, code, data] of frames) {
          const result = decodeNativeResult(operation, { kind: FrameKind.R, id, code, data });
          if (!result.ok) throw new Error("模拟回执格式错误。");
          env.policy.recordUnpersisted({ operation_id: randomUUID(), pico_request_id: id,
            originating_communication_generation: generation, communication_generation: generation, observed_at,
            observation: { kind: ObservationKind.Terminal, result: { ...result.result, reason: "private-credential" } } });
        }
        const storage = storageDiagnostics(DiagnosticView.Records, env.writer, env.policy);
        if (storage.view !== DiagnosticView.Records) throw new Error("缺少存储诊断。");
        expect(storage.fault?.phase).toBe(SegmentValidationPhase.Settlement);
        expect(storage.fault?.validation_code).toBe(failure instanceof PumpContextError ? PumpContextErrorCode.InvalidFact : undefined);
        expect(storage.fault?.last_durable_boundary).toEqual(env.writer.status().last_durable_boundary);
        expect(storage.records.slice(-2)).toMatchObject([
          { persisted: false, pico_request_id: 1134, requested_steps: -186, sent_steps: 0, board_delta: 0, basis: "SW" },
          { persisted: false, pico_request_id: 1135, target_id: 1134, requested_steps: -186, executed_steps: 0, basis: "BOARD",
            b1_stop_state: "NOT_SENT", b2_stop_state: "CONFIRMED", target_receipt: { result_code: "ABORTED", effect: "N", basis: "SW", counts: { board_delta: 0 } } },
        ]);
        const snapshot = { saved_at: observed_at, revision: 1, dropped: 0, incidents: [], storage };
        expect(createValidator(ManagementDiagnosticsSchema)(snapshot).valid).toBe(true);
        expect(JSON.stringify(snapshot)).not.toContain("private-credential");
        const output = formatManagementDiagnostics(snapshot);
        for (const text of ["未落盘证据", "Pico #1134", "Pico #1135", "目标原号 #1134", "板端增量 0", "执行脉冲 0", "段结算"]) expect(output).toContain(text);
        expect(output).not.toContain("private-credential");
      } finally { env.session.release(env.binding_id); await env.port.close(); }
    }, 30_000);
});
