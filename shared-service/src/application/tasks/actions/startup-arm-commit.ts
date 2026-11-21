import { JournalEventType } from "../../../../../contracts/src/journal-schema.js";
import type { Correlation } from "../../../../../contracts/src/journal.js";
import { EffectCommitPhase } from "../../../../../contracts/src/simulation-commit.js";
import { StartupArmReserveDraftSchema, StartupArmSettleDraftSchema, StartupPreparationReserveDraftSchema, StartupPreparationSettleDraftSchema, StartupLifecycleOperation } from "../../../../../contracts/src/startup-lifecycle-commit.js";
import type { StartupArmDraft } from "../../../../../contracts/src/startup-lifecycle-commit.js";
import { createValidator } from "../../../../../contracts/src/validation.js";
import type { ValidationResult } from "../../../../../contracts/src/validation.js";
import { immutableCopy } from "../../../domain/collections.js";
import { StartupArmError, StartupArmErrorCode } from "./startup-arm-transition.js";
import type { StartupArmTransition } from "./startup-arm-transition.js";

export type StartupArmCommitIdentity = Readonly<{ commit_id: string; correlation: Correlation; parent_node_id: string; arm_node_id: string; now_ms: number }>;
abstract class ArmCommitPreparer {
  abstract readonly operation: Exclude<StartupLifecycleOperation, StartupLifecycleOperation.Inspect>;
  protected abstract validate(input: unknown): ValidationResult<StartupArmDraft>;
  protected correlation(input: Correlation): Correlation { const { member_index: _member, ...trace } = input; return trace; }
  prepare(transition: StartupArmTransition, identity: StartupArmCommitIdentity): StartupArmDraft {
    const checked = this.validate({ event_type: JournalEventType.StartupLifecycleCommitted, commit_id: identity.commit_id, correlation: this.correlation(identity.correlation),
      input_event_ids: transition.input_event_ids, settlement_keys: transition.settlement_keys, changes: transition.changes,
      payload: { operation: this.operation, action_result: transition.action_result, parent_node_id: identity.parent_node_id,
        arm_node_id: identity.arm_node_id, now_ms: identity.now_ms } });
    if (!checked.valid) throw new StartupArmError(StartupArmErrorCode.InvalidState);
    return immutableCopy(checked.value);
  }
}
class ReserveArmPreparer extends ArmCommitPreparer {
  override readonly operation = StartupLifecycleOperation.ReserveArm;
  private readonly validator = createValidator(StartupArmReserveDraftSchema);
  protected override validate(input: unknown) { return this.validator(input); }
  protected override correlation(input: Correlation): Correlation {
    const { pico_request_id: _pico, ...trace } = super.correlation(input); return trace;
  }
}
class SettleArmPreparer extends ArmCommitPreparer {
  override readonly operation = StartupLifecycleOperation.SettleArm;
  private readonly validator = createValidator(StartupArmSettleDraftSchema);
  protected override validate(input: unknown) { return this.validator(input); }
}
const preparers: Readonly<Record<EffectCommitPhase, ArmCommitPreparer>> = Object.freeze({
  [EffectCommitPhase.Reserve]: new ReserveArmPreparer(), [EffectCommitPhase.Settle]: new SettleArmPreparer(),
});
class ReservePreparation extends ArmCommitPreparer {
  override readonly operation = StartupLifecycleOperation.ReservePreparation;
  protected override validate = createValidator(StartupPreparationReserveDraftSchema);
  protected override correlation(input: Correlation): Correlation {
    const { pico_request_id: _pico, ...trace } = super.correlation(input); return trace;
  }
}
class SettlePreparation extends ArmCommitPreparer {
  override readonly operation = StartupLifecycleOperation.SettlePreparation;
  protected override validate = createValidator(StartupPreparationSettleDraftSchema);
}
const preparation = Object.freeze({ [EffectCommitPhase.Reserve]: new ReservePreparation(), [EffectCommitPhase.Settle]: new SettlePreparation() });
export function startupArmCommit(transition: StartupArmTransition, identity: StartupArmCommitIdentity): StartupArmDraft {
  return (transition.preparation ? preparation : preparers)[transition.phase].prepare(transition, identity);
}
