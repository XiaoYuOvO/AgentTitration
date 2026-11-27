import { randomUUID } from "node:crypto";
import { CalibrationAxis } from "../../../../contracts/src/calibration-fit.js";
import { CalibrationEvidenceKind, DispositionAction, RebuildStep, RecoveryStage, type CalibrationCase, type CalibrationEvidence,
  type DispositionInput, type DispositionReadback } from "../../../../contracts/src/calibration-disposition.js";
import { MotionMode } from "../../../../contracts/src/device-results.js";
import { ValveSetting, type CalibrationMove } from "../../../../contracts/src/workbench-calibration.js";
import type { CalibrationAttempt } from "../persistence/calibration-journal.js";

export function currentCalibrationCase(attempts: CalibrationAttempt[], reviews: CalibrationEvidence[]) {
  const retired = new Set<string>();
  for (const review of reviews) {
    if (review.kind === CalibrationEvidenceKind.RecoveredPump) retired.add(review.operation_id);
    if (review.kind !== CalibrationEvidenceKind.Incident) continue;
    if (review.incident.stage !== RecoveryStage.Complete) {
      const original = attempts.filter(a => review.incident.operation_ids.includes(a.operation_id));
      return { ...caseEvidence(original), ...review.incident };
    }
    for (const id of review.incident.operation_ids) retired.add(id);
  }
  const open = attempts.filter(a => !a.terminal && !retired.has(a.operation_id)), first = open[0];
  if (!first) return null;
  const original = open.filter(a => a.request_id === first.request_id);
  const required = new Set(original.flatMap(a => a.steps));
  if (required.has(RebuildStep.X) || required.has(RebuildStep.Y)) required.add(RebuildStep.Z);
  if (required.has(RebuildStep.Pump)) required.add(RebuildStep.Valve);
  return { original_request_id: first.request_id, active_request_id: null, stage: RecoveryStage.Observation, observation: null, executed_steps: null,
    operation_ids: original.map(a => a.operation_id), ...caseEvidence(original), steps: Object.values(RebuildStep).filter(step => required.has(step)), completed: [], revision: 0 } satisfies CalibrationCase;
}
function caseEvidence(original: CalibrationAttempt[]) {
  const first_home_fault = original.find(a => a.first_home_fault)?.first_home_fault;
  return { pico_ids: original.map(a => a.target_id), ...(first_home_fault && { first_home_fault }) };
}

type Inputs<A extends DispositionAction> = Extract<DispositionInput, { action: A }>;
type RecoveryInput = Exclude<DispositionInput, Inputs<DispositionAction.ConfirmEmptyLimit | DispositionAction.PrepareMotion | DispositionAction.ObserveStop | DispositionAction.ReleaseStop>>;
type Runtime = {
  save(next: CalibrationCase): Promise<void>;
  observe(): Promise<DispositionReadback>;
  verifyStop(fault?: string): Promise<void>;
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
      if (this.state.steps.includes(RebuildStep.Pump) && (!input.visible_liquid.trim() || !input.liquid_disposition.trim())) throw new Error("请登记可见液体及处置。");
      const observed_state = await this.runtime.observe();
      await this.save({ stage: observed_state.mode === MotionMode.Fault ? RecoveryStage.FaultRecovery : RecoveryStage.Confirmation,
        observed_state, latest_state: observed_state, observation: { safe_to_home: input.safe_to_home,
        visible_liquid: input.visible_liquid.trim(), liquid_disposition: input.liquid_disposition.trim() } });
    },
    [DispositionAction.RecoverFault]: async () => {
      if (this.state.stage !== RecoveryStage.FaultRecovery || !this.state.observation) throw new Error("请先登记故障现场观察。");
      const expected = this.state.latest_state?.fault_code;
      const latest_state = await this.runtime.observe();
      await this.save({ latest_state });
      if (latest_state.mode === MotionMode.Fault && latest_state.fault_code !== expected)
        throw new Error(`Pico 本次故障为 ${latest_state.fault_code}，请核对新故障后重新确认。`);
      await this.runtime.verifyStop(latest_state.fault_code);
      const restored = await this.runtime.observe();
      if (restored.mode !== MotionMode.Unarmed || restored.armed || restored.fault_code !== "NONE") {
        await this.save({ latest_state: restored });
        throw new Error(`解除锁存后读回 ${restored.mode} / ${restored.fault_code}，请重新核对。`);
      }
      await this.save({ stage: RecoveryStage.Confirmation, latest_state: restored });
    },
    [DispositionAction.Rebuild]: async input => {
      if (!this.state.observation || this.state.stage !== RecoveryStage.Confirmation) throw new Error("请先提交现场处置观察。");
      const latest_state = await this.runtime.observe();
      if (latest_state.mode === MotionMode.Fault) {
        await this.save({ stage: RecoveryStage.FaultRecovery, latest_state });
        throw new Error(`Pico 锁存 ${latest_state.fault_code}，请处置故障后明确确认解除锁存。`);
      }
      const axes = this.state.steps.some(s => s === RebuildStep.Z || s === RebuildStep.X || s === RebuildStep.Y);
      if (axes && !this.state.observation.safe_to_home && !input.safe_to_home) throw new Error("请确认受影响机构可安全归零。");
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
