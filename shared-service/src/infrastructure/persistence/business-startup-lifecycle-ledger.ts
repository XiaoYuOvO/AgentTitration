import { StartupArmError } from "../../application/tasks/actions/startup-arm-transition.js";
import { EntityKind } from "../../../../contracts/src/common.js";
import { JournalEventType } from "../../../../contracts/src/journal-schema.js";
import type { DurableReceipt } from "../../../../contracts/src/journal.js";
import { StartupLifecycleOperation } from "../../../../contracts/src/startup-lifecycle-commit.js";
import type { StartupArmDraft, StartupArmReserveDraft, StartupLifecycleDraft } from "../../../../contracts/src/startup-lifecycle-commit.js";
import type { SimulationBusinessDraft, SimulationBusinessEntity } from "../../../../contracts/src/simulation-commit.js";
import type { SimulationDeviceEntity } from "../../../../contracts/src/simulation-device.js";
import type { SimulationTaskEntity } from "../../../../contracts/src/simulation-task.js";
import { EffectCommitPhase, singleMemberSettlementKey } from "../../../../contracts/src/simulation-commit.js";
import { TaskStatus } from "../../../../contracts/src/task-state.js";
import { ActionType } from "../../../../contracts/src/plan.js";
import { NativeOperation } from "../../../../contracts/src/device.js";
import { matchesPublishedEntity } from "../../domain/published-entity.js";
import { deviceBoundarySettlement } from "../../application/tasks/core/device-boundary-task-control.js";
import { startupTaskTimestamp } from "../../application/tasks/actions/startup-task-context.js";
import { startupArmIntent, reservedStartupDeviceChanges, settledStartupDeviceChanges, startupArmResources, type ArmUnit } from "../../application/tasks/actions/startup-arm-transition.js";
import { immutableCopy, matchesFieldChanges } from "../../domain/collections.js";
import { startupInspectionMatches } from "./business-startup-inspection-matching.js";
import type { DurableFact } from "./business-commit-state.js";
import { reservedEffectEvidence, sameMemberOwner } from "./reserved-effect-facts.js";

type Entities = ReadonlyMap<string, SimulationBusinessEntity>;
type Before = Readonly<{ task: SimulationTaskEntity; device: SimulationDeviceEntity }>;
type Original = Readonly<{ draft: StartupArmReserveDraft; before: Before; receipt: DurableReceipt }>;
type View = Readonly<{ entities: Entities; facts: ReadonlyMap<string, DurableFact>; originals: ReadonlyMap<string, Original> }>;
type CommitMap = { [O in StartupLifecycleOperation]: Extract<StartupLifecycleDraft, { payload: { operation: O } }> };
function before(entities: Entities, draft: StartupArmDraft): Before | undefined {
  const task = entities.get(`task/${draft.changes[0].entity_id}`), device = entities.get(`device/${draft.changes[1].entity_id}`);
  return task?.entity_kind === EntityKind.Task && device?.entity_kind === EntityKind.Device ? { task, device } : undefined;
}
const armCommands: ReadonlySet<NativeOperation> = new Set([NativeOperation.Home, NativeOperation.Arm, NativeOperation.Disarm, NativeOperation.Enable, NativeOperation.State]);
function isStartupUnit(unit: SimulationTaskEntity["value"]["inflight_unit"]): unit is ArmUnit {
  return unit !== null && "command" in unit && armCommands.has(unit.command.operation) && unit.next_progress.action === ActionType.Start && !unit.next_progress.completed;
}
function reserveChangesMatch(input: Before, draft: StartupArmReserveDraft): boolean {
  const { context, device, execution, pending } = startupArmIntent({ ...input, preparation: draft.payload.operation === StartupLifecycleOperation.ReservePreparation,
    now_ms: draft.payload.now_ms, parent_node_id: draft.payload.parent_node_id, arm_node_id: draft.payload.arm_node_id,
    execution_identity: { unit_id: draft.correlation.unit_id, operation_id: draft.correlation.operation_id } });
  const running = context.running.value;
  return matchesFieldChanges(running, draft.changes[0].replacement.value, { progress: pending, inflight_unit: execution, updated_at: context.now,
    task_version: running.task_version + 1, progress_seq: running.progress_seq + 1 })
    && matchesFieldChanges(device.value, draft.changes[1].replacement.value, reservedStartupDeviceChanges(device, execution.command))
    && draft.settlement_keys[0] === singleMemberSettlementKey(execution.operation_id, EffectCommitPhase.Reserve);
}
abstract class StartupHandler<O extends StartupLifecycleOperation> {
  abstract matches(view: View, draft: CommitMap[O]): boolean;
  published(_entities: Entities, _draft: CommitMap[O], _receipt: DurableReceipt): Original | null { return null; }
}
class InspectHandler extends StartupHandler<StartupLifecycleOperation.Inspect> {
  override matches(view: View, draft: CommitMap[StartupLifecycleOperation.Inspect]): boolean { return startupInspectionMatches(view.entities, draft); }
}
class ReserveArmHandler extends StartupHandler<StartupLifecycleOperation.ReserveArm> {
  override matches(view: View, draft: StartupArmReserveDraft): boolean {
    if ([...view.entities.values()].some(entity => entity.entity_kind === EntityKind.Task && entity.value.inflight_unit !== null)) return false;
    const input = before(view.entities, draft);
    if (!input || draft.correlation.communication_generation !== input.device.value.communication_generation
      || draft.correlation.task_id !== input.task.entity_id || draft.correlation.action_id !== input.task.value.action_ids[input.task.value.action_index]) return false;
    return reserveChangesMatch(input, draft);
  }
  override published(entities: Entities, draft: StartupArmReserveDraft, receipt: DurableReceipt): Original {
    const input = before(entities, draft); if (!input) throw new Error("Published startup reservation lost its original entities.");
    return immutableCopy({ draft, before: input, receipt });
  }
}
type Settlement = CommitMap[StartupLifecycleOperation.SettleArm | StartupLifecycleOperation.SettlePreparation];
function settlementIdentityMatches(original: StartupArmReserveDraft, draft: Settlement): boolean {
  return (original.payload.operation === StartupLifecycleOperation.ReservePreparation) === (draft.payload.operation === StartupLifecycleOperation.SettlePreparation)
    && draft.payload.parent_node_id === original.payload.parent_node_id && draft.payload.arm_node_id === original.payload.arm_node_id
    && draft.settlement_keys[0] === singleMemberSettlementKey(draft.correlation.operation_id, EffectCommitPhase.Settle);
}
function settleChangesMatch(original: Original, current: Before, facts: ReadonlyMap<string, DurableFact>, draft: Settlement): boolean {
  const [reservedTask, reservedDevice] = original.draft.changes, status = deviceBoundarySettlement(reservedTask.replacement, current.task);
  const unit = reservedTask.replacement.value.inflight_unit;
  if (!isStartupUnit(unit) || status === null || !matchesPublishedEntity(current.device, reservedDevice.replacement)) return false;
  const evidence = reservedEffectEvidence(facts, draft.correlation, draft.input_event_ids[0], { commit_id: original.draft.commit_id,
    receipt: original.receipt, snapshot: original.before.task.value.snapshot, unit, resources: startupArmResources(unit.command) });
  if (!evidence) return false;
  const value = current.task.value, now = startupTaskTimestamp(current.task, draft.payload.now_ms);
  return matchesFieldChanges(value, draft.changes[0].replacement.value, { status, progress: unit.next_progress, inflight_unit: null,
    updated_at: now, finished_at: status === TaskStatus.Cancelled ? now : null, task_version: value.task_version + 1, progress_seq: value.progress_seq + 1 })
    && matchesFieldChanges(original.before.device.value, draft.changes[1].replacement.value,
      settledStartupDeviceChanges(original.before.device, current.device, unit, evidence.binding, evidence.saved, draft.commit_id));
}
class SettleArmHandler extends StartupHandler<StartupLifecycleOperation.SettleArm | StartupLifecycleOperation.SettlePreparation> {
  override matches(view: View, draft: CommitMap[StartupLifecycleOperation.SettleArm | StartupLifecycleOperation.SettlePreparation]): boolean {
    const original = view.originals.get(draft.correlation.operation_id), current = before(view.entities, draft);
    if (!original || !current || !sameMemberOwner(original.draft.correlation, draft.correlation)) return false;
    return settlementIdentityMatches(original.draft, draft) && settleChangesMatch(original, current, view.facts, draft);
  }
}
const handlers: { readonly [O in StartupLifecycleOperation]: StartupHandler<O> } = Object.freeze({
  [StartupLifecycleOperation.ReservePreparation]: new ReserveArmHandler(), [StartupLifecycleOperation.SettlePreparation]: new SettleArmHandler(),
  [StartupLifecycleOperation.Inspect]: new InspectHandler(), [StartupLifecycleOperation.ReserveArm]: new ReserveArmHandler(), [StartupLifecycleOperation.SettleArm]: new SettleArmHandler(),
});
function matches<O extends StartupLifecycleOperation>(operation: O, view: View, draft: CommitMap[O]): boolean { return handlers[operation].matches(view, draft); }
function published<O extends StartupLifecycleOperation>(operation: O, entities: Entities, draft: CommitMap[O], receipt: DurableReceipt): Original | null {
  return handlers[operation].published(entities, draft, receipt);
}
export class StartupLifecycleLedger {
  private originals = new Map<string, Original>();
  private keys = new Set<string>();
  has(key: string): boolean { return this.keys.has(key); }
  checkpoint(expired: ReadonlySet<string>) {
    return {
      originals: [...this.originals].filter(([, entry]) => !expired.has(entry.draft.correlation.task_id)),
      keys: [...this.keys],
    };
  }
  restore(saved: ReturnType<StartupLifecycleLedger["checkpoint"]>): void {
    this.originals = new Map(saved.originals);
    this.keys = new Set(saved.keys);
  }
  fork(): StartupLifecycleLedger {
    const copy = new StartupLifecycleLedger();
    copy.originals = new Map(this.originals); copy.keys = new Set(this.keys); return copy;
  }
  matches(entities: Entities, facts: ReadonlyMap<string, DurableFact>, draft: StartupLifecycleDraft): boolean {
    try { return matches(draft.payload.operation, { entities, facts, originals: this.originals }, draft); } catch (error) {
      if (error instanceof StartupArmError) return false;
      throw error;
    }
  }
  remember(entities: Entities, draft: SimulationBusinessDraft, receipt: DurableReceipt): void {
    if (draft.event_type !== JournalEventType.StartupLifecycleCommitted) return;
    const original = published(draft.payload.operation, entities, draft, receipt);
    if (original) this.originals.set(original.draft.correlation.operation_id, original);
    for (const key of draft.settlement_keys) this.keys.add(key);
  }
}
