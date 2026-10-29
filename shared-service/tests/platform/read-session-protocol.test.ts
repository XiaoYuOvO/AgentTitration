import { describe, expect, expectTypeOf, it } from "vitest";
import { WriteOutcome } from "../../../contracts/src/journal.js";
import { FileBackendOperation, NtRelativeFaultOperation, Win32Operation } from "../../src/infrastructure/platform/native-file-errors.js";
import { ReadSessionErrorCode, ReadSessionOp, ReadSessionReplyKind, ReadSessionTechnicalOperation, readSessionFault, validateReadSessionReply } from "../../src/infrastructure/platform/read-session-protocol.js";
import type { ReadSessionFaultOperation } from "../../src/infrastructure/platform/read-session-protocol.js";

const generation = "00000000-0000-4000-8000-000000000001";

describe("文件会话故障边界", () => {
  it("本地工厂保留操作和阶段的精确类型及原值", () => {
    const error = readSessionFault(ReadSessionOp.Read, ReadSessionErrorCode.InvalidReadRange, "invalid range", 87);
    expectTypeOf(error.operation).toEqualTypeOf<ReadSessionOp.Read>();
    expectTypeOf(error.phase).toEqualTypeOf<ReadSessionOp.Read>();
    expectTypeOf(error.code).toEqualTypeOf<ReadSessionErrorCode>();
    expectTypeOf<ReadSessionFaultOperation>().toEqualTypeOf<ReadSessionOp | ReadSessionTechnicalOperation | FileBackendOperation | NtRelativeFaultOperation>();
    expect(error).toEqual({ operation: "read", phase: "read", code: "INVALID_READ_RANGE", platform_code: 87, message: "invalid range", write_outcome: "not_started" });
  });

  it.each([
    { operation: FileBackendOperation.AppendFull, phase: Win32Operation.WriteFile, code: Win32Operation.WriteFile },
    { operation: "external_native_operation", phase: "external_native_phase", code: "external_native_failure" },
  ])("Worker 接收原生或扩展故障 $code", (fields) => {
    const packet = {
      version: 1, generation, request_id: 1, kind: ReadSessionReplyKind.Fault,
      error: { ...fields, platform_code: 112, message: "native failure", write_outcome: WriteOutcome.Uncertain },
    };
    const result = validateReadSessionReply(packet);
    expect(result.valid).toBe(true);
    if (result.valid) expect(result.value).toEqual(packet);
  });
});
