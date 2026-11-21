import { StartupArmError } from "../../application/tasks/actions/startup-arm-transition.js";
import { EntityKind } from "../../../../contracts/src/common.js";
import { JournalEventType } from "../../../../contracts/src/journal-schema.js";
import type { DurableReceipt } from "../../../../contracts/src/journal.js";
import { StartupLifecycleOperation } from "../../../../contracts/src/startup-lifecycle-commit.js";
import type { StartupArmDraft, StartupArmReserveDraft, StartupLifecycleDraft } from "../../../../contracts/src/startup-lifecycle-commit.js";
import type { SimulationBusinessDraft, SimulationBusinessEntity } from "../../../../contracts/src/simulation-commit.js";
import type { SimulationDeviceEntity } from "../../../../contracts/src/simulation-device.js";
import type { SimulationTaskEntity } from "../../../../contracts/src/simulation-task.js";
import { StartupArmReservation } from "../../application/tasks/actions/startup-arm-transition.js";
import type { StartupArmTransition } from "../../application/tasks/actions/startup-arm-transition.js";
import { startupArmCommit } from "../../application/tasks/actions/startup-arm-commit.js";
import { immutableCopy, sameValue } from "../../domain/collections.js";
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
function reservation(draft: StartupArmReserveDraft, input: Before): StartupArmReservation {
  return StartupArmReservation.create({ ...input, preparation: draft.payload.operation === StartupLifecycleOperation.ReservePreparation, now_ms: draft.payload.now_ms, parent_node_id: draft.payload.parent_node_id, arm_node_id: draft.payload.arm_node_id,
    execution_identity: { unit_id: draft.correlation.unit_id, operation_id: draft.correlation.operation_id } });
}
function transitionMatches(transition: StartupArmTransition, draft: StartupArmDraft, nodes: StartupArmDraft["payload"]): boolean {
  return sameValue(draft, startupArmCommit(transition, { commit_id: draft.commit_id, correlation: draft.correlation,
    parent_node_id: nodes.parent_node_id, arm_node_id: nodes.arm_node_id, now_ms: draft.payload.now_ms }));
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
    return transitionMatches(reservation(draft, input).reservation, draft, draft.payload);
  }
  override published(entities: Entities, draft: StartupArmReserveDraft, receipt: DurableReceipt): Original {
    const input = before(entities, draft); if (!input) throw new Error("Published startup reservation lost its original entities.");
    return immutableCopy({ draft, before: input, receipt });
  }
}
class SettleArmHandler extends StartupHandler<StartupLifecycleOperation.SettleArm | StartupLifecycleOperation.SettlePreparation> {
  override matches(view: View, draft: CommitMap[StartupLifecycleOperation.SettleArm | StartupLifecycleOperation.SettlePreparation]): boolean {
    const original = view.originals.get(draft.correlation.operation_id), current = before(view.entities, draft);
    if (!original || !current || !sameMemberOwner(original.draft.correlation, draft.correlation)) return false;
    const prepared = reservation(original.draft, original.before);
    const evidence = reservedEffectEvidence(view.facts, draft.correlation, draft.input_event_ids[0], { commit_id: original.draft.commit_id,
      receipt: original.receipt, snapshot: original.before.task.value.snapshot, unit: prepared.unit, resources: prepared.resources });
    if (!evidence) return false;
    const settled = prepared.settle({ ...current, now_ms: draft.payload.now_ms }, evidence.binding, evidence.saved, draft.commit_id);
    return transitionMatches(settled, draft, original.draft.payload);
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
