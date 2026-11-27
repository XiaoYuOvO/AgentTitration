import { describe, it, expect } from "vitest";
import { JournalEventType } from "../../../contracts/src/journal-schema.js";
import { TimelineSelection } from "../../src/cli-timeline.js";
import { diagnosticTimelineRow } from "../../src/infrastructure/persistence/diagnostic-timeline-row.js";
import { formatPreflight } from "../../src/cli-preflight.js";
import type { RecordData } from "../../src/infrastructure/persistence/journal-codec.js";
import { ClientPurpose } from "../../../contracts/src/common.js";

describe("运行诊断与逐来源预检", () => {
  it("按同代原号串接并汇总 RESULT 补查，保留原失败且排除原始帧", () => {
    const id = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", generation = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
    const select = new TimelineSelection(new Map([["pico-id", "87"]]));
    let seq = 0;
    function include(event_type: JournalEventType, pico: number, payload: object) {
      const r = diagnosticTimelineRow({ record_seq: ++seq, event_type, correlation: { communication_generation: generation, pico_request_id: pico },
        service_instance_id: id, payload, recorded_at: "2026-11-26T12:00:00Z", event_id: id } as RecordData);
      select.accept(r);
    }
    include(JournalEventType.SendIntent, 87, { command: { operation: "HOME" }, frame: "PRIVATE" });
    include(JournalEventType.ProtocolRegistered, 87, {});
    for (const q of [88, 89]) {
      include(JournalEventType.SendIntent, q, { command: { operation: "RESULT", params: { target_id: 87 } } });
      include(JournalEventType.ProtocolRegistered, q, {});
      include(JournalEventType.DeviceObservation, q, { observation: { kind: "terminal", result: { operation: "RESULT", result_code: "OK",
        payload: { target_id: 87, operation: "HOME", phase: "TERMINAL", result_code: "FAILED", original_data: { reason: "HOME_LIMIT_NOT_SEEN" } } } } });
    }
    include(JournalEventType.ProtocolRegistered, 90, {});
    include(JournalEventType.DeviceObservation, 91, { observation: { kind: "system_state",
      state: { last_terminal_id: 87, active_id: 0, mode: "FAULT", fault_code: "BOARD_FAULT" } } });
    expect(select.rows).toHaveLength(6);
    expect(select.rows[1]).toMatchObject({ operation: "HOME", pico_id: 87 });
    expect(select.rows[4]).toMatchObject({ target_id: 87, count: 2, outcome: "HOME/TERMINAL/FAILED", reason: "HOME_LIMIT_NOT_SEEN" });
    expect(select.rows.at(-1)).toMatchObject({ last_terminal_id: 87, state_mode: "FAULT", reason: "BOARD_FAULT" });
    expect(JSON.stringify(select.rows)).not.toContain("PRIVATE");
  });
  it("逐来源显示十进制毫升、未知库存和清洗份额", () => {
    const text = formatPreflight({ ready: false, checked_at: "2026-11-26T12:00:00Z", revision: 3, mock: true,
      service_instance_id: "", purpose: ClientPurpose.Mcp, issues: [], source_budgets: [{ source_id: "A", label: "来源甲", required_ml: "2.5",
        cleaning_ml: "0.5", remaining_ml: null, reserved_ml: "0", shortage_ml: null, calibrations: [{ calibration_id: "P", version: 2 }] }] });
    expect(text).toContain("预检有阻碍");
    expect(text).toContain("来源甲 [A]\t2.5\t0.5\t未知\t0\t未知\tP@2");
  });
});
