import { randomUUID } from "node:crypto";
import { CalibrationAxis } from "../../../../contracts/src/calibration-fit.js";
import { CalibrationEvidenceKind, DispositionAction, RebuildStep, RecoveryStage, type CalibrationCase, type CalibrationEvidence,
  type DispositionInput } from "../../../../contracts/src/calibration-disposition.js";
import { ValveSetting, type CalibrationMove } from "../../../../contracts/src/workbench-calibration.js";
import type { CalibrationAttempt } from "../persistence/calibration-journal.js";

export function currentCalibrationCase(attempts: CalibrationAttempt[], reviews: CalibrationEvidence[]) {
  const retired = new Set<string>();
  for (const review of reviews) {
    if (review.kind === CalibrationEvidenceKind.RecoveredPump) retired.add(review.operation_id);
    if (review.kind !== CalibrationEvidenceKind.Incident) continue;
    if (review.incident.stage !== RecoveryStage.Complete) return review.incident;
    for (const id of review.incident.operation_ids) retired.add(id);
  }
  const open = attempts.filter(a => !a.terminal && !retired.has(a.operation_id)), first = open[0];
  if (!first) return null;
  const original = open.filter(a => a.request_id === first.request_id);
  const required = new Set(original.flatMap(a => a.steps));
  if (required.has(RebuildStep.X) || required.has(RebuildStep.Y)) required.add(RebuildStep.Z);
  if (required.has(RebuildStep.Pump)) required.add(RebuildStep.Valve);
  return { original_request_id: first.request_id, active_request_id: null, stage: RecoveryStage.Observation, observation: null, executed_steps: null,
    operation_ids: original.map(a => a.operation_id), steps: Object.values(RebuildStep).filter(step => required.has(step)), completed: [], revision: 0 } satisfies CalibrationCase;
}

type Inputs<A extends DispositionAction> = Extract<DispositionInput, { action: A }>;
type RecoveryInput = Exclude<DispositionInput, Inputs<DispositionAction.ConfirmEmptyLimit>>;
type Runtime = {
  save(next: CalibrationCase): Promise<void>;
  verifyStop(): Promise<void>;
  move(input: CalibrationMove, requestId: string): Promise<unknown>;
  version(): number;
  authorized(): boolean;
  pending(): CalibrationAttempt[];
};
export class FieldCalibrationCase {
  constructor(private state: CalibrationCase, private readonly runtime: Runtime) {}
  private async save(change: Partial<CalibrationCase>) {
    const next = { ...this.state, ...change, revision: this.state.revision + 1 };
    await this.runtime.save(next);
    this.state = next;
  }
  async run<A extends RecoveryInput["action"]>(input: Extract<RecoveryInput, { action: A }> & { action: A }) {
    if (!this.runtime.authorized() || input.original_request_id !== this.state.original_request_id) throw new Error("现场处置对象或权限已改变。");
    return this.actions[input.action](input);
  }
  private readonly actions: { [A in RecoveryInput["action"]]: (input: Inputs<A>) => Promise<void> } = {
    [DispositionAction.Observe]: async input => {
      if (this.state.stage !== RecoveryStage.Observation) throw new Error("已登记现场观察，请核对剩余步骤。");
      const axes = this.state.steps.some(s => s === RebuildStep.Z || s === RebuildStep.X || s === RebuildStep.Y);
      if (axes && !input.safe_to_home) throw new Error("请确认受影响机构可安全归零。");
      if (this.state.steps.includes(RebuildStep.Pump) && (!input.visible_liquid.trim() || !input.liquid_disposition.trim())) throw new Error("请登记可见液体及处置。");
      await this.runtime.verifyStop();
      await this.save({ stage: RecoveryStage.Confirmation, observation: { safe_to_home: input.safe_to_home,
        visible_liquid: input.visible_liquid.trim(), liquid_disposition: input.liquid_disposition.trim() } });
    },
    [DispositionAction.Rebuild]: async () => {
      if (!this.state.observation || this.state.stage !== RecoveryStage.Confirmation) throw new Error("请先提交现场处置观察。");
      await this.runtime.verifyStop();
      const interrupted = this.runtime.pending().filter(a => a.request_id === this.state.active_request_id);
      await this.save({ stage: RecoveryStage.Rebuilding, active_request_id: null,
        operation_ids: [...new Set([...this.state.operation_ids, ...interrupted.map(a => a.operation_id)])] });
      await this.rebuild();
    },
    [DispositionAction.JogPump]: async input => {
      this.requirePump();
      await this.perform({ axis: CalibrationAxis.Syringe, pulses: input.pulses, speed_raw: input.speed_raw, clearance_confirmed: true,
        expected_device_state_version: this.runtime.version() });
      await this.save({ active_request_id: null });
    },
    [DispositionAction.ConfirmTop]: async () => {
      this.requirePump();
      const request_id = await this.perform({ confirm_syringe_zero: true, expected_device_state_version: this.runtime.version() });
      await this.completeStep(RebuildStep.Pump, request_id);
      await this.rebuild();
    },
  };
  private requirePump() {
    if (this.state.stage !== RecoveryStage.PumpAlignment) throw new Error("请先确认当前待重建步骤。");
  }
  private async perform(input: CalibrationMove) {
    if (!this.runtime.authorized()) throw new Error("现场授权已失效。");
    const id = randomUUID();
    await this.save({ active_request_id: id });
    try { await this.runtime.move(input, id); }
    catch (error) {
      const affected = this.runtime.pending().filter(a => a.request_id === id);
      await this.save({ stage: RecoveryStage.Confirmation, active_request_id: null, operation_ids: [...new Set([...this.state.operation_ids, ...affected.map(a => a.operation_id)])] });
      throw error;
    }
    return id;
  }
  private async completeStep(step: RebuildStep, request_id: string) {
    await this.save({ stage: RecoveryStage.Rebuilding, active_request_id: null, completed: [...this.state.completed, { step, request_id }] });
  }
  private async rebuild() {
    const remaining = this.state.steps.filter(s => !this.state.completed.some(done => done.step === s));
    for (const step of remaining) {
      if (step === RebuildStep.Pump) { await this.save({ stage: RecoveryStage.PumpAlignment }); return; }
      const action = this.moves[step];
      const id = await this.perform({ ...action, expected_device_state_version: this.runtime.version() });
      await this.completeStep(step, id);
    }
    await this.save({ stage: RecoveryStage.Complete });
  }
  private readonly moves = {
    [RebuildStep.Z]: { home: CalibrationAxis.Z }, [RebuildStep.X]: { home: CalibrationAxis.X }, [RebuildStep.Y]: { home: CalibrationAxis.Y },
    [RebuildStep.Valve]: { valve: ValveSetting.Dispense },
  } as const;
}
