import { describe, expect, it } from "vitest";
import { NativeOperation } from "../../../contracts/src/device.js";
import { decodeNativeCommandResult } from "../../src/infrastructure/device/native-result.js";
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
});
