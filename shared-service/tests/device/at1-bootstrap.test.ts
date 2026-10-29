import { FrameKind } from "../../src/ports/device.js";
import { describe, expect, it } from "vitest";
import { decodeSyncResult } from "../../src/infrastructure/device/sync-result.js";
import type { WireFrame } from "../../src/ports/device.js";

describe("AT1 设备装配", () => {
  it("同步结果保留完整状态且只接受本次 challenge", () => {
    const challenge = "1234567890abcdef1234567890abcdef";
    const frame: WireFrame = { kind: FrameKind.R, id: 0, code: "OK",
      data: `NONE,N,SW,${challenge},m1-sim,1,7,SYNCED,UNARMED,4,0,NONE,0,6,0,NONE,4096,2,3000,60000` };
    expect(decodeSyncResult(frame, challenge)).toMatchObject({
      challenge, firmware_version: "m1-sim", last_received_id: 7, state_version: 4,
      comm_state: "SYNCED", active_id: 0, max_frame_bytes: 4096, heartbeat_timeout_ms: 3000,
    });
    expect(decodeSyncResult(frame, "00000000000000000000000000000000")).toBeNull();
  });
});
