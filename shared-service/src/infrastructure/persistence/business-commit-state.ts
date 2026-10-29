import { EntityKind } from "../../../../contracts/src/common.js";
export enum BusinessCommitPreparationStatus {
  Ready = "ready",
}
import { WriteStatus, WriteRejectionCode, ObservationKind } from "../../../../contracts/src/journal.js";
import { JournalEventType } from "../../../../contracts/src/journal-schema.js";
import { EffectCommitPhase } from "../../../../contracts/src/simulation-commit.js";
import { PhysicalKnowledge } from "../../../../contracts/src/physical-state.js";
import { PhysicalBasis } from "../../../../contracts/src/inventory.js";
import { ExecutionUnitKind } from "../../../../contracts/src/execution-unit.js";
import { createHash } from "node:crypto";
import type { Static } from "@sinclair/typebox";
import type { ActionProgress } from "../../../../contracts/src/action-progress.js";
import type { ActionResult } from "../../../../contracts/src/action-decision.js";
import type { DeepReadonly } from "../../../../contracts/src/common.js";
import { M1FactDraftSchema } from "../../../../contracts/src/device-observation.js";
import type { SimulationInventoryEntity } from "../../../../contracts/src/inventory.js";
import type { CommitResult, DurableReceipt } from "../../../../contracts/src/journal.js";
import { SimulationBusinessCommitSchema, singleMemberSettlementKey } from "../../../../contracts/src/simulation-commit.js";
import type { SimulationBusinessCommit, SimulationBusinessEntity, SimulationEffectDraft, SimulationInitializationDraft } from "../../../../contracts/src/simulation-commit.js";
import type { SimulationDeviceEntity } from "../../../../contracts/src/simulation-device.js";
import type { SimulationTaskEntity } from "../../../../contracts/src/simulation-task.js";
import { TaskBusinessCommitSchema } from "../../../../contracts/src/task-commit.js";
import { createValidator } from "../../../../contracts/src/validation.js";
import { canonicalJson } from "./canonical-json.js";

const validateLocalCommit = createValidator(TaskBusinessCommitSchema);
const validateSimulationCommit = createValidator(SimulationBusinessCommitSchema);
export const validateSimulationFact = createValidator(M1FactDraftSchema);
export type DurableFactDraft = DeepReadonly<Static<typeof M1FactDraftSchema>>;
export type CommitRejection = Extract<CommitResult, { status: "rejected" }>;
export type CommitSnapshot = Readonly<{ draft: SimulationBusinessCommit; content_hash: string }>;
type CommitEntry = { content_hash: string; receipt: DurableReceipt | null };
type DurableFact = Readonly<{ draft: DurableFactDraft; receipt: DurableReceipt; service_instance_id: string }>;
export type PreparedBusinessCommit = Readonly<{
  status: BusinessCommitPreparationStatus.Ready;
  record_draft: { event_type: SimulationBusinessCommit["event_type"]; correlation: SimulationBusinessCommit["correlation"]; payload: object };
  publish: (receipt: DurableReceipt) => void;
}>;

function reject(code: CommitRejection["code"], message: string): CommitRejection {
  return { status: WriteStatus.Rejected, code, message };
}
function entityKey(entity: { entity_kind: string; entity_id: string }): string {
  return `${entity.entity_kind}/${entity.entity_id}`;
}
export function snapshotBusinessCommit(input: unknown, simulation = false): CommitSnapshot {
  const text = canonicalJson(input);
  const copy: unknown = JSON.parse(text);
  const checked = simulation ? validateSimulationCommit(copy) : validateLocalCommit(copy);
  if (!checked.valid) throw new Error("Invalid closed business commit.");
  return { draft: checked.value, content_hash: createHash("sha256").update(text, "utf8").digest("hex") };
}
function taskReferencesMatch(entity: SimulationTaskEntity, task_id: string | undefined, result: ActionResult | null): boolean {
  const task = entity.value;
  if (entity.entity_id !== task.task_id || task_id !== entity.entity_id
    || task.action_ids.length !== task.plan.move_list.length || task.action_index >= task.action_ids.length) return false;
  const matchesProgress = (progress: ActionProgress): boolean => task.action_ids[progress.action_index] === progress.action_id
    && task.plan.move_list[progress.action_index]?.action === progress.action;
  if (task.progress !== null && (!matchesProgress(task.progress) || task.progress.action_index !== task.action_index)) return false;
  if (task.pause !== null && task.pause.action_id !== task.action_ids[task.action_index]) return false;
  if (task.inflight_unit !== null && (!matchesProgress(task.inflight_unit.next_progress)
    || task.inflight_unit.next_progress.action_index !== task.action_index || task.inflight_unit.plan_revision !== task.plan_revision)) return false;
  if (result !== null && !matchesProgress(result.progress)) return false;
  const budgets = new Set<string>();
  const calibrations = Object.values(task.snapshot.calibrations);
  for (const budget of task.budgets) {
    if (task.action_ids[budget.action_index] !== budget.action_id || !task.plan.move_list[budget.action_index]
      || budgets.has(budget.action_id) || !calibrations.some((calibration) => calibration.calibration_id === budget.calibration_id
        && calibration.version === budget.calibration_version)) return false;
    budgets.add(budget.action_id);
  }
  return true;
}
function isDeviceEffect(draft: SimulationBusinessCommit): draft is SimulationEffectDraft {
  return draft.event_type === JournalEventType.EffectCommitted && (draft.payload.phase === EffectCommitPhase.Reserve || draft.payload.phase === EffectCommitPhase.Settle);
}

export class BusinessCommitState {
  private entities = new Map<string, SimulationBusinessEntity>();
  private commits = new Map<string, CommitEntry>();
  private settlements = new Map<string, SimulationEffectDraft>();
  private facts = new Map<string, DurableFact>();

  readTask(task_id: string): SimulationTaskEntity | null {
    const entity = this.entities.get(`task/${task_id}`);
    return entity?.entity_kind === EntityKind.Task ? structuredClone(entity) : null;
  }
  readDevice(device_id: string): SimulationDeviceEntity | null {
    const entity = this.entities.get(`device/${device_id}`);
    return entity?.entity_kind === EntityKind.Device ? structuredClone(entity) : null;
  }
  readInventory(source_id: string): SimulationInventoryEntity | null {
    const entity = this.entities.get(`inventory/${source_id}`);
    return entity?.entity_kind === EntityKind.Inventory ? structuredClone(entity) : null;
  }
  rememberDurableFact(draft: DurableFactDraft, receipt: DurableReceipt, service_instance_id: string): void {
    this.facts.set(receipt.event_id, { draft, receipt, service_instance_id });
  }

  prepare(snapshot: CommitSnapshot): PreparedBusinessCommit | CommitRejection | Extract<CommitResult, { status: "already_committed" }> {
    const { draft, content_hash } = snapshot;
    const prior = this.commits.get(draft.commit_id);
    if (prior) {
      if (prior.content_hash !== content_hash) return reject(WriteRejectionCode.IdentityConflict, "Commit ID already has different content.");
      if (prior.receipt === null) throw new Error("Committed entry lacks a durable receipt.");
      return { status: WriteStatus.AlreadyCommitted, commit_id: draft.commit_id, receipt: prior.receipt };
    }
    for (const key of draft.settlement_keys) {
      if (this.settlements.has(key)) return reject(WriteRejectionCode.IdentityConflict, "Settlement identity already committed.");
    }
    const keys = new Set<string>();
    for (const change of draft.changes) {
      const entity = change.replacement, key = entityKey(change);
      if (keys.has(key) || change.entity_kind !== entity.entity_kind || change.entity_id !== entity.entity_id) {
        return reject(WriteRejectionCode.IdentityConflict, "Entity replacement identities do not match.");
      }
      keys.add(key);
      if (entity.entity_kind === EntityKind.Task) {
        if (draft.event_type === JournalEventType.SimulationInitialized || !taskReferencesMatch(entity, draft.correlation.task_id, draft.payload.action_result)) {
          return reject(WriteRejectionCode.IdentityConflict, "Task entity or action references do not match.");
        }
      } else if (entity.entity_kind === EntityKind.Device ? entity.entity_id !== entity.value.device_id : entity.entity_id !== entity.value.source_id) {
        return reject(WriteRejectionCode.IdentityConflict, "Device or inventory value identity does not match.");
      }
    }
    if (draft.event_type === JournalEventType.SimulationInitialized && !this.initializationMatches(draft)) {
      return reject(WriteRejectionCode.IdentityConflict, "Simulation initialization identities or evidence do not match.");
    }
    if (isDeviceEffect(draft) && !this.effectMatches(draft)) {
      return reject(WriteRejectionCode.IdentityConflict, "Effect reservation or durable fact identities do not match.");
    }
    for (const change of draft.changes) {
      const current = this.entities.get(entityKey(change)), replacement = change.replacement;
      if (draft.event_type === JournalEventType.TaskAccepted || draft.event_type === JournalEventType.SimulationInitialized) {
        if (current || change.expected_version !== 0 || replacement.version !== 1) return reject(WriteRejectionCode.VersionConflict, "Entity already exists.");
      } else if (!current || current.version !== change.expected_version || current.version === Number.MAX_SAFE_INTEGER
        || replacement.version !== current.version + 1) {
        return reject(WriteRejectionCode.VersionConflict, "Entity storage version does not match.");
      }
    }
    const entities = new Map(this.entities), commits = new Map(this.commits), settlements = new Map(this.settlements);
    for (const change of draft.changes) entities.set(entityKey(change), structuredClone(change.replacement));
    const entry: CommitEntry = { content_hash, receipt: null };
    commits.set(draft.commit_id, entry);
    if (isDeviceEffect(draft)) for (const key of draft.settlement_keys) settlements.set(key, draft);
    const { event_type, correlation, payload, commit_id, input_event_ids, settlement_keys, changes } = draft;
    return {
      status: BusinessCommitPreparationStatus.Ready,
      record_draft: { event_type, correlation, payload: { ...payload, commit_id, input_event_ids, settlement_keys, changes } },
      publish: (receipt) => {
        entry.receipt = receipt;
        this.entities = entities;
        this.commits = commits;
        this.settlements = settlements;
      },
    };
  }

  private initializationMatches(draft: SimulationInitializationDraft): boolean {
    if ([...this.entities.values()].some((entity) => entity.entity_kind === EntityKind.Device || entity.entity_kind === EntityKind.Inventory)
      || draft.changes.filter((change) => change.entity_kind === EntityKind.Device).length !== 1) return false;
    const declaration = draft.payload.initialization_evidence_id;
    const evidence = new Set<string>([declaration]);
    for (const [event_id, fact] of this.facts) {
      if (fact.draft.event_type === JournalEventType.DeviceObservation) {
        evidence.add(event_id);
        evidence.add(fact.draft.payload.evidence_id);
      }
    }
    const validEvidence = (value: unknown): boolean => {
      if (value === null || typeof value !== "object") return true;
      if ("knowledge" in value && value.knowledge === "known") {
        if (!("evidence_ids" in value) || !Array.isArray(value.evidence_ids)
          || !value.evidence_ids.every((id: unknown) => typeof id === "string" && evidence.has(id))) return false;
        if (value.evidence_ids.includes(declaration) && "basis" in value
          && (value.basis === "board_reported" || value.basis === "measured")) return false;
      }
      return Object.values(value).every(validEvidence);
    };
    return draft.changes.every((change) => {
      const entity = change.replacement;
      if (!validEvidence(entity.value)) return false;
      if (entity.entity_kind === EntityKind.Device) return true;
      return entity.value.knowledge !== PhysicalKnowledge.Known || (entity.value.basis === PhysicalBasis.OperatorDeclared
        && entity.value.evidence_ids.includes(declaration));
    });
  }

  private effectMatches(draft: SimulationEffectDraft): boolean {
    const { operation_id, task_id, action_id, unit_id } = draft.correlation;
    if (draft.settlement_keys[0] !== singleMemberSettlementKey(operation_id, draft.payload.phase)) return false;
    const [taskChange, deviceChange, inventoryChange] = draft.changes;
    const current = this.entities.get(entityKey(taskChange));
    if (current?.entity_kind !== EntityKind.Task || taskChange.entity_id !== task_id
      || current.value.action_ids[current.value.action_index] !== action_id) return false;
    const unit = draft.payload.phase === EffectCommitPhase.Reserve ? taskChange.replacement.value.inflight_unit : current.value.inflight_unit;
    if (!unit || unit.kind !== ExecutionUnitKind.Device || unit.operation_id !== operation_id || unit.unit_id !== unit_id
      || unit.next_progress.action_id !== action_id || unit.plan_revision !== current.value.plan_revision
      || unit.member_effects[0].source_id !== inventoryChange.entity_id) return false;
    if (draft.payload.phase === EffectCommitPhase.Reserve) {
      return current.value.inflight_unit === null && taskChange.replacement.value.progress?.pending_unit_id === unit_id;
    }
    const reservation = this.settlements.get(singleMemberSettlementKey(operation_id, EffectCommitPhase.Reserve));
    if (!reservation || reservation.correlation.task_id !== task_id || reservation.correlation.unit_id !== unit_id
      || reservation.changes[1].entity_id !== deviceChange.entity_id || reservation.changes[2].entity_id !== inventoryChange.entity_id
      || canonicalJson(reservation.changes[0].replacement.value.inflight_unit) !== canonicalJson(unit)) return false;
    const device = this.entities.get(entityKey(deviceChange));
    if (device?.entity_kind !== EntityKind.Device) return false;
    const reserveReceipt = this.commits.get(reservation.commit_id)?.receipt;
    if (!reserveReceipt) return false;
    const result = draft.payload.action_result;
    if (result !== null && (result.evidence_ids.length !== draft.input_event_ids.length
      || result.evidence_ids.some((id) => !draft.input_event_ids.includes(id)))) return false;
    for (const event_id of draft.input_event_ids) {
      const fact = this.facts.get(event_id);
      if (!fact || fact.draft.event_type !== JournalEventType.DeviceObservation) return false;
      const { correlation, payload } = fact.draft;
      if (payload.operation_id !== operation_id || correlation.operation_id !== operation_id
        || correlation.task_id !== task_id || correlation.action_id !== action_id || correlation.unit_id !== unit_id
        || payload.observation.kind !== ObservationKind.Terminal || payload.observation.result.operation !== unit.command.operation
        || correlation.communication_generation !== payload.originating_communication_generation || correlation.pico_request_id !== payload.pico_request_id
        || payload.originating_communication_generation !== device.value.communication_generation
        || payload.observed_communication_generation !== device.value.communication_generation) return false;
      const intent = [...this.facts.values()].find((candidate) => {
        if (candidate.draft.event_type !== JournalEventType.SendIntent) return false;
        const original = candidate.draft.payload, linked = candidate.draft.correlation;
        return candidate.receipt.record_seq > reserveReceipt.record_seq && candidate.receipt.record_seq < fact.receipt.record_seq
          && candidate.service_instance_id === payload.originating_service_instance_id
          && original.operation_id === operation_id && original.unit_id === unit_id
          && original.communication_generation === payload.originating_communication_generation && original.pico_request_id === payload.pico_request_id
          && linked.task_id === task_id && linked.action_id === action_id && linked.unit_id === unit_id && linked.operation_id === operation_id
          && linked.communication_generation === original.communication_generation && linked.pico_request_id === original.pico_request_id
          && original.reservation_commit_ids.includes(reservation.commit_id)
          && canonicalJson(original.command) === canonicalJson(unit.command) && canonicalJson(original.member_effects) === canonicalJson(unit.member_effects);
      });
      if (!intent) return false;
    }
    return true;
  }
}
