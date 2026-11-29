import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import { ActionType, type Plan } from "../../../contracts/src/plan.js";
import { PhysicalBasis, StateCertainty } from "../../../contracts/src/physical-state.js";
import type { SimulationDevice } from "../../../contracts/src/simulation-device.js";
import { waterPreCleanSteps, waterSourceId, waterValve } from "../../src/domain/water-route.js";
import { fillPlanDefaults } from "../../src/domain/fixed-plan.js";
import { withCleaningWaterRoute } from "../../src/infrastructure/runtime/runtime-calibration-records.js";
import { createInitialSimulationDevice } from "../../src/infrastructure/simulation/initial-device.js";
import { createSimulationSnapshot } from "../../src/infrastructure/simulation/snapshot-fixture.js";

const snapshot = withCleaningWaterRoute(createSimulationSnapshot());
const dispense = (target_tube: number) => ({ action: ActionType.Water as const, volume_ml: 0.5, target_tube });
const clean = { action: ActionType.Clean as const, cycles: snapshot.actions.pre_clean.cycles };
const event_id = randomUUID();

function known<T>(value: T) {
  return { knowledge: StateCertainty.Known as const, value, basis: PhysicalBasis.CommandDerived, evidence_ids: [event_id],
    device_state_version: 1, candidate: null, unknown_reason: null };
}

function completedTransfer(pathVersion: number): SimulationDevice {
  const { value: device } = createInitialSimulationDevice(randomUUID());
  return { ...device, liquid_path: { ...device.liquid_path, knowledge: StateCertainty.Known, version: pathVersion,
    syringe_contents: known({ volume_nl: { numerator: "0", denominator: "1" }, source_id: null, batch_id: null }),
    valve: { valve_version: 1, output_us: known(snapshot.actions.standalone_clean.dispense_us) }, evidence_ids: [event_id],
    last_completed_action: { action: ActionType.Add, action_id: randomUUID(), event_id, target: {
      layout_id: snapshot.layout.layout_id, layout_version: snapshot.layout.version, tube_id: 0, liquid_path_version: 2,
    } },
  } };
}

describe("加水前置清洗", () => {
  it("从已有移液记录识别同管免洗，换管仍清洗", () => {
    const plan: Plan = { move_list: [dispense(0), dispense(0), dispense(1)] };
    expect([...waterPreCleanSteps(fillPlanDefaults(plan), snapshot, completedTransfer(2))]).toEqual([2]);
  });

  it("此前移液的液路已变化时重新清洗，并复用计划已有的足量清洗", () => {
    const plan: Plan = { move_list: [dispense(0), clean, dispense(1)] };
    expect([...waterPreCleanSteps(fillPlanDefaults(plan), snapshot, completedTransfer(3))]).toEqual([0]);
  });

  it("以清洗水源和实机清洗阀位取水", () => {
    const { transfer_valve: _legacy, ...actions } = snapshot.actions;
    const candidate = { ...snapshot, actions: { ...actions, standalone_clean: { ...actions.standalone_clean, intake_us: 499, dispense_us: 1501 } },
      bindings: { ...snapshot.bindings, valve_water: randomUUID() } };
    expect(waterSourceId(candidate)).toBe(snapshot.bindings.syringe_clean);
    expect(waterValve(candidate)).toEqual({ intake_us: 499, dispense_us: 1501, settle_ms: actions.standalone_clean.valve_settle_ms });
  });
});
