import { describe, expect, expectTypeOf, it } from "vitest";
import { WriteOutcome } from "../../../contracts/src/journal.js";
import { FileSessionErrorCode, FileSessionOp, FileSessionReplyKind, FileSessionTechnicalOperation, fileSessionFault, validateFileSessionReply } from "../../src/infrastructure/platform/file-session-protocol.js";
import type { FileSessionFaultOperation } from "../../src/infrastructure/platform/file-session-protocol.js";

const generation = "00000000-0000-4000-8000-000000000001";

describe("文件会话故障边界", () => {
  it("本地工厂保留操作和阶段的精确类型及原值", () => {
    const error = fileSessionFault(FileSessionOp.Read, FileSessionErrorCode.InvalidReadRange, "invalid range", 87);
    expectTypeOf(error.operation).toEqualTypeOf<FileSessionOp.Read>();
    expectTypeOf(error.phase).toEqualTypeOf<FileSessionOp.Read>();
    expectTypeOf(error.code).toEqualTypeOf<FileSessionErrorCode>();
    expectTypeOf<FileSessionFaultOperation>().toEqualTypeOf<FileSessionOp | FileSessionTechnicalOperation>();
    expect(error).toEqual({ operation: "read", phase: "read", code: "INVALID_READ_RANGE", platform_code: 87, message: "invalid range", write_outcome: "not_started" });
  });

  it.each([
    { operation: FileSessionOp.Append, phase: FileSessionOp.Append, code: FileSessionErrorCode.PlatformError },
    { operation: "external_native_operation", phase: "external_native_phase", code: "external_native_failure" },
  ])("Worker 接收原生或扩展故障 $code", (fields) => {
    const packet = {
      version: 1, generation, request_id: 1, kind: FileSessionReplyKind.Fault,
      error: { ...fields, platform_code: 112, message: "native failure", write_outcome: WriteOutcome.Uncertain },
    };
    const result = validateFileSessionReply(packet);
    expect(result.valid).toBe(true);
    if (result.valid) expect(result.value).toEqual(packet);
  });
});
