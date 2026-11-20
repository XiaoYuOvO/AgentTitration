import { EntityKind } from "../../../../contracts/src/common.js";
import { TaskStatus } from "../../../../contracts/src/task-state.js";
export enum BusinessCommitPreparationStatus {
  Ready = "ready",
}
import { WriteStatus, WriteRejectionCode } from "../../../../contracts/src/journal.js";
import { JournalEventType } from "../../../../contracts/src/journal-schema.js";
import { EffectCommitPhase, singleMemberSettlementKey } from "../../../../contracts/src/simulation-commit.js";
import { PhysicalKnowledge } from "../../../../contracts/src/physical-state.js";
import { PhysicalBasis } from "../../../../contracts/src/inventory.js";
import { createHash } from "node:crypto";
import type { Static } from "@sinclair/typebox";
import type { ActionResult } from "../../../../contracts/src/action-decision.js";
import type { DeepReadonly } from "../../../../contracts/src/common.js";
import { M1FactDraftSchema } from "../../../../contracts/src/device-observation.js";
import type { SimulationInventoryEntity } from "../../../../contracts/src/inventory.js";
import type { CommitResult, DurableReceipt } from "../../../../contracts/src/journal.js";
import type { SimulationBusinessCommit, SimulationBusinessEntity, SimulationEffectDraft, SimulationInitializationDraft, SimulationPositionEffectDraft, SimulationValveEffectDraft, SimulationPumpEffectDraft, SimulationIntakePumpDraft, SimulationCleanParallelDraft } from "../../../../contracts/src/simulation-commit.js";
import type { SimulationDeviceEntity } from "../../../../contracts/src/simulation-device.js";
import type { SimulationTaskEntity } from "../../../../contracts/src/simulation-task.js";
import { createValidator } from "../../../../contracts/src/validation.js";
import { canonicalJson } from "./canonical-json.js";
import { effectMatches } from "./business-effect-matching.js";
import { hasTaskUnitRegistration, uvControlMatches } from "./business-uv-control-matching.js";
import { taskFaultMatches } from "./business-task-fault-matching.js";
import { isValveEffect, valveEffectMatches } from "./business-valve-matching.js";
import { isIntakePumpEffect, intakePumpEffectMatches } from "./business-intake-pump-matching.js";
import { isCleanParallelEffect, cleanParallelEffectMatches } from "./business-clean-parallel-matching.js";
import { isPumpEffect, pumpEffectMatches } from "./business-pump-matching.js";
import { isPositionEffect, positionEffectMatches } from "./business-position-matching.js";
import { positionQueryMatches } from "./business-position-query-matching.js";
import { shakeCompletionMatches } from "./business-shake-completion-matching.js";
import { waterLifecycleMatches } from "./business-water-lifecycle-matching.js";
import { addLifecycleMatches } from "./business-add-lifecycle-matching.js";
import { dropwiseLifecycleMatches } from "./business-dropwise-lifecycle-matching.js";
import { titrationLifecycleMatches } from "./business-titration-lifecycle-matching.js";
import { titrationControlMatches } from "./business-titration-control-matching.js";
import { waterControlMatches } from "./business-water-control-matching.js";
import { deviceBoundaryControlMatches } from "./business-shake-control-matching.js";
import { prepareTitrationBudgetRevision } from "../../application/tasks/titration-budget-revision.js";
import { isAtomicBudgetRevision, prepareAtomicBudgetRevision, projectAtomicBudgetWindow } from "../../application/tasks/prepare-atomic-budget-revision.js";
import type { TitrationBudgetRevisionCommit } from "../../../../contracts/src/titration-budget-revision.js";
import { sameValue } from "../../domain/collections.js";
import { StartupLifecycleLedger } from "./business-startup-lifecycle-ledger.js";
import { VisionReadyLedger } from "./vision-ready-ledger.js";
import { ReconciliationCaseLedger } from "./reconciliation-case-ledger.js";
import type { ReconciliationScope } from "../../../../contracts/src/reconciliation-query.js";
import type { ReconciliationSubmitInput } from "../../../../contracts/src/reconciliation-submit.js";
import type { VisionProjectSnapshot } from "../../../../contracts/src/vision-project.js";
import { TitrationSegmentLedger } from "./titration-segment-ledger.js";
import { TitrationRefillLedger } from "./titration-refill-ledger.js";
import { FinalReviewOutcome, TitrationLifecycleOperation } from "../../../../contracts/src/titration-lifecycle-commit.js";
import type { TitrationFinalReviewResolutionCommit, TitrationFinalReviewStartCommit } from "../../../../contracts/src/titration-lifecycle-commit.js";
import { isTitrationSegmentEffect } from "../../application/tasks/titration-segment-effect-draft.js";
import type { VisionReady } from "../../../../contracts/src/vision-session.js";
import type { VisionReadyObservationDraft } from "../../../../contracts/src/vision-ready-observation.js";
import { WaterLifecycleOperation } from "../../../../contracts/src/water-lifecycle-commit.js";
import { AddLifecycleOperation } from "../../../../contracts/src/add-lifecycle-commit.js";
import { DropwiseLifecycleOperation } from "../../../../contracts/src/dropwise-lifecycle-commit.js";
import { isCleanWait, cleanWaitMatches } from "./business-clean-wait-matching.js";
import { isCleanCycle, cleanCycleMatches } from "./business-clean-cycle-matching.js";
import { isCleanCompletion, cleanCompletionMatches } from "./business-clean-completion-matching.js";
import { isPositionAdvance, positionAdvanceMatches } from "./business-position-advance-matching.js";
import { publishedPositionAnchor, resumedPositionAnchor } from "./business-position-anchor.js";
import type { PositionAnchor } from "./business-position-anchor.js";
import { TaskCommitOperation } from "../../../../contracts/src/task-commit.js";
import { deviceStateMatches } from "./business-device-state-matching.js";
import { simulationLiquidGenerationKey, simulationLiquidResetMatches } from "./business-simulation-liquid-matching.js";
import { taskReferencesMatch } from "./business-task-references.js";
import { createRecoveryCommit, recoveryMatches } from "./business-recovery-matching.js";
import type { RecoveryCommitRequest } from "./business-recovery-matching.js";
import type { JournalBoundary } from "./journal-codec.js";

import { validateBusinessCommit } from "./business-commit-validation.js";
export const validateSimulationFact = createValidator(M1FactDraftSchema);
export type DurableFactDraft = DeepReadonly<Static<typeof M1FactDraftSchema>>;
export type CommitRejection = Extract<CommitResult, { status: "rejected" }>;
export type BusinessRecordIdentity = Readonly<{ event_id: string; previous: Readonly<{ record_seq: number; record_hash: string }> | null }>;
export type CommitSnapshot = Readonly<{ draft: SimulationBusinessCommit; content_hash: string; record_identity: BusinessRecordIdentity | null }>;
type CommitEntry = Readonly<{ content_hash: string; receipt: DurableReceipt }>;
export type PublishedSettlement = Readonly<{ draft: SimulationEffectDraft; receipt: DurableReceipt }>;
export type EffectBefore = Readonly<{ task: SimulationTaskEntity; device: SimulationDeviceEntity }>;
export type PublishedPositionSettlement = Readonly<{
  draft: SimulationPositionEffectDraft; receipt: DurableReceipt; position_before: EffectBefore | null;
}>;
export type PublishedValveSettlement = Readonly<{ draft: SimulationValveEffectDraft; receipt: DurableReceipt; valve_before: EffectBefore | null }>;
export type PublishedPumpSettlement = Readonly<{ draft: SimulationPumpEffectDraft; receipt: DurableReceipt; pump_before: EffectBefore | null }>;
export type IntakePumpBefore = EffectBefore & Readonly<{ inventory: SimulationInventoryEntity }>;
export type PublishedIntakePumpSettlement = Readonly<{ draft: SimulationIntakePumpDraft; receipt: DurableReceipt; intake_before: IntakePumpBefore | null }>;
export type CleanParallelBefore = EffectBefore & Readonly<{ inventories: readonly SimulationInventoryEntity[] }>;
export type PublishedCleanParallelSettlement = Readonly<{ draft: SimulationCleanParallelDraft; receipt: DurableReceipt; parallel_before: CleanParallelBefore | null }>;
export type PublishedEffectSettlement = PublishedSettlement | PublishedPositionSettlement | PublishedValveSettlement | PublishedPumpSettlement | PublishedIntakePumpSettlement | PublishedCleanParallelSettlement;
export type DurableFact = Readonly<{ draft: DurableFactDraft; receipt: DurableReceipt; service_instance_id: string }>;
type AlreadyCommitted = Extract<CommitResult, { status: "already_committed" }>;
export type PreparedBusinessCommit = Readonly<{
  status: BusinessCommitPreparationStatus.Ready;
  record_identity: BusinessRecordIdentity | null;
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
  const checked = validateBusinessCommit(copy, simulation);
  if (!checked.valid) throw new Error("Invalid closed business commit.");
  const draft = checked.value;
  const record_identity = draft.event_type === JournalEventType.BudgetRevisionCommitted && isAtomicBudgetRevision(draft)
    ? { event_id: draft.commit_id, previous: null }
    : draft.event_type === JournalEventType.RecoveryCommitted
    ? { event_id: draft.payload.recovery_event_id, previous: { ...draft.payload.previous_boundary } }
    : draft.event_type === JournalEventType.ShakeLifecycleCommitted || isCleanCompletion(draft) ? { event_id: draft.payload.completion_event_id, previous: null }
    : ((draft.event_type === JournalEventType.WaterLifecycleCommitted && draft.payload.operation === WaterLifecycleOperation.Complete)
       || (draft.event_type === JournalEventType.AddLifecycleCommitted && draft.payload.operation === AddLifecycleOperation.Complete)
        || (draft.event_type === JournalEventType.DropwiseLifecycleCommitted && draft.payload.operation === DropwiseLifecycleOperation.Complete))
      ? { event_id: draft.payload.completion_event_id, previous: null }
      : draft.event_type === JournalEventType.SimulationLiquidReset ? { event_id: draft.payload.reset_event_id, previous: null }
       : draft.event_type === JournalEventType.TitrationLifecycleCommitted
          && (draft.payload.operation === TitrationLifecycleOperation.ResolveFinalReview || draft.payload.operation === TitrationLifecycleOperation.Complete)
         ? { event_id: draft.commit_id, previous: null } : null;
  return { draft, record_identity, content_hash: createHash("sha256").update(text, "utf8").digest("hex") };
}
function replacementReferencesMatch(entity: SimulationBusinessEntity, task_id: string | undefined, result: ActionResult | null): boolean {
  if (entity.entity_kind === EntityKind.Task) return taskReferencesMatch(entity, task_id, result);
  return entity.entity_id === (entity.entity_kind === EntityKind.Device ? entity.value.device_id : entity.value.source_id);
}
function isFinalReviewStart(draft: SimulationBusinessCommit): draft is TitrationFinalReviewStartCommit {
  return draft.event_type === JournalEventType.TitrationLifecycleCommitted && draft.payload.operation === TitrationLifecycleOperation.BeginFinalReview;
}
function isCompletedFinalReview(draft: SimulationBusinessCommit): draft is TitrationFinalReviewResolutionCommit {
  return draft.event_type === JournalEventType.TitrationLifecycleCommitted && draft.payload.operation === TitrationLifecycleOperation.ResolveFinalReview
    && draft.payload.outcome === FinalReviewOutcome.Completed;
}
function isDeviceEffect(draft: SimulationBusinessCommit): draft is SimulationEffectDraft {
  return draft.event_type === JournalEventType.EffectCommitted && draft.payload.operation === TaskCommitOperation.Advance
    && (draft.payload.phase === EffectCommitPhase.Reserve || draft.payload.phase === EffectCommitPhase.Settle);
}

export class BusinessCommitState {
  private entities = new Map<string, SimulationBusinessEntity>();
  private commits = new Map<string, CommitEntry>();
  private settlements = new Map<string, PublishedEffectSettlement>();
  private facts = new Map<string, DurableFact>();
  private positionAnchors = new Map<string, PositionAnchor>();
  private simulationLiquidGenerations = new Set<string>();
  private startupLedger = new StartupLifecycleLedger();
  private visionLedger = new VisionReadyLedger();
  private visionProjects = new Map<string, VisionProjectSnapshot>();
  private reconciliation = new ReconciliationCaseLedger();

  readReconciliation(reconciliation_id?: string, service_instance_id?: string) {
    return this.reconciliation.read(this.entities, this.facts.values(), reconciliation_id, service_instance_id);
  }
  listReconciliations(scope: ReconciliationScope) { return this.reconciliation.summaries(this.entities, this.facts.values(), scope); }
  checkReconciliation(input: ReconciliationSubmitInput, service_instance_id: string) {
    return this.reconciliation.check(input, this.entities, this.facts, service_instance_id);
  }
  publishReconciliation(input: ReconciliationSubmitInput, receipt: DurableReceipt, service_instance_id: string, recorded_at: string): void {
    const entities = this.reconciliation.apply(input, this.entities, this.facts, receipt, service_instance_id, recorded_at);
    if (entities !== null) this.entities = entities;
  }
  private segmentLedger = new TitrationSegmentLedger();
  private refillLedger = new TitrationRefillLedger();

  readVisionProjects(): readonly VisionProjectSnapshot[] { return structuredClone([...this.visionProjects.values()]); }
  hasVisionProject(project_id: string): boolean { return this.visionProjects.has(project_id.toLowerCase()); }
  publishVisionProject(project: VisionProjectSnapshot): void {
    const key = project.vision_project_id.toLowerCase();
    if (this.visionProjects.has(key)) throw new Error("Duplicate journaled vision project identity.");
    this.visionProjects.set(key, structuredClone(project));
  }

  readTitrationRefill(request_id: string) { return this.refillLedger.read(request_id); }
  readRefillWindowBasis(request_id: string, operation_id: string) {
    const refill = this.refillLedger.read(request_id);
    const valve = this.settlements.get(singleMemberSettlementKey(operation_id, EffectCommitPhase.Settle));
    if (!refill || !valve || !("valve_before" in valve) || valve.draft.correlation.operation_id !== operation_id) return null;
    return { refill, valve: structuredClone({ draft: valve.draft, receipt: valve.receipt }) };
  }

  readTitrationSegment(request_id: string) { return this.segmentLedger.read(request_id); }
  readVisionReady(binding_id: string) { return this.visionLedger.read(binding_id); }
  readLatestVisionReady(task_id: string) { return this.visionLedger.readLatest(task_id); }
  readFinalReview(event_id: string) { return this.visionLedger.readFinalReview(event_id); }
  readTitrationEndpoint(event_id: string) { return this.visionLedger.readEndpoint(event_id); }
  readPositionAnchor(task_id: string): PositionAnchor | null {
    const anchor = this.positionAnchors.get(task_id);
    return anchor ? structuredClone(anchor) : null;
  }
  readVisionWindow(commit_id: string) { return this.visionLedger.readWindow(commit_id); }
  readLatestVisionWindow(task_id: string) { return this.visionLedger.readLatestWindow(task_id); }
  prepareVisionReady(ready: VisionReady, service_instance_id: string) { return this.visionLedger.prepare(this.entities, ready, service_instance_id); }
  replayVisionReady(draft: VisionReadyObservationDraft, receipt: DurableReceipt, service_instance_id: string): void {
    this.visionLedger.replay(this.entities, draft, receipt, service_instance_id);
  }

  unfinishedTaskIds(): string[] {
    return [...this.entities.values()].filter(entity => entity.entity_kind === EntityKind.Task
      && entity.value.status !== TaskStatus.Succeeded && entity.value.status !== TaskStatus.Failed && entity.value.status !== TaskStatus.Cancelled
      && !this.reconciliation.isResolvedTask(entity.entity_id))
      .map(entity => entity.entity_id).sort();
  }
  readTask(task_id: string): SimulationTaskEntity | null {
    const entity = this.entities.get(`task/${task_id}`);
    return entity?.entity_kind === EntityKind.Task ? structuredClone(entity) : null;
  }
  hasTaskUnitRegistration(task: SimulationTaskEntity, service_instance_id: string): boolean {
    return hasTaskUnitRegistration(this.facts, task, service_instance_id);
  }

  readDevice(device_id: string): SimulationDeviceEntity | null {
    const entity = this.entities.get(`device/${device_id}`);
    return entity?.entity_kind === EntityKind.Device ? structuredClone(entity) : null;
  }
  readInventory(source_id: string): SimulationInventoryEntity | null {
    const entity = this.entities.get(`inventory/${source_id}`);
    return entity?.entity_kind === EntityKind.Inventory ? structuredClone(entity) : null;
  }
  recoveryCommit(input: RecoveryCommitRequest, previous: JournalBoundary) {
    return createRecoveryCommit(this.entities, input, previous);
  }
  fork(): BusinessCommitState {
    const copy = new BusinessCommitState();
    const snapshot = structuredClone({ entities: this.entities, commits: this.commits, settlements: this.settlements, facts: this.facts, positionAnchors: this.positionAnchors, simulationLiquidGenerations: this.simulationLiquidGenerations });
    copy.entities = snapshot.entities;
    copy.commits = snapshot.commits;
    copy.settlements = snapshot.settlements;
    copy.facts = snapshot.facts;
    copy.positionAnchors = snapshot.positionAnchors;
    copy.simulationLiquidGenerations = snapshot.simulationLiquidGenerations;
    copy.startupLedger = this.startupLedger.fork();
    copy.reconciliation = this.reconciliation.fork();
    copy.visionLedger = this.visionLedger.fork();
    copy.visionProjects = structuredClone(this.visionProjects);
    copy.segmentLedger = this.segmentLedger.fork();
    copy.refillLedger = this.refillLedger.fork();
    for (const index of [copy.commits, copy.settlements, copy.facts, copy.positionAnchors]) {
      for (const entry of index.values()) Object.freeze(entry.receipt);
    }
    return copy;
  }
  acceptsFact(draft: DurableFactDraft): boolean {
    return !this.segmentLedger.withdrawnOperation(draft.payload.operation_id);
  }
  rememberDurableFact(draft: DurableFactDraft, receipt: DurableReceipt, service_instance_id: string): void {
    if (!this.acceptsFact(draft)) throw new Error("A withdrawn segment cannot have device facts.");
    this.facts.set(receipt.event_id, { draft, receipt, service_instance_id });
  }

  prepare(snapshot: CommitSnapshot): PreparedBusinessCommit | CommitRejection | AlreadyCommitted {
    const prior = this.priorCommit(snapshot);
    if (prior) return prior;
    const { draft } = snapshot;
    const rejection = this.settlementConflict(draft) ?? this.replacementConflict(draft)
      ?? this.simulationLiquidConflict(draft) ?? this.waterLifecycleConflict(draft) ?? this.shakeCompletionConflict(draft) ?? this.addLifecycleConflict(draft) ?? this.pumpConflict(draft) ?? this.cleanCycleConflict(draft) ?? this.cleanCompletionConflict(draft) ?? this.domainConflict(draft) ?? this.versionConflict(draft);
    if (rejection) return rejection;
    const before = (isPositionEffect(draft) || isValveEffect(draft) || isPumpEffect(draft) || isIntakePumpEffect(draft) || isCleanParallelEffect(draft))
      && draft.payload.phase === EffectCommitPhase.Reserve ? this.effectBefore(draft) : null;
    const entities = new Map(this.entities);
    for (const change of draft.changes) entities.set(entityKey(change), structuredClone(change.replacement));
    const { event_type, correlation, payload, commit_id, input_event_ids, settlement_keys, changes } = draft;
    return {
      status: BusinessCommitPreparationStatus.Ready, record_identity: snapshot.record_identity,
      record_draft: { event_type, correlation, payload: { ...payload, commit_id, input_event_ids, settlement_keys, changes } },
      publish: (receipt) => this.publish(snapshot, entities, receipt, before),
    };
  }

  private priorCommit({ draft, content_hash }: CommitSnapshot): CommitRejection | AlreadyCommitted | null {
    const prior = this.commits.get(draft.commit_id);
    if (!prior) return null;
    if (prior.content_hash !== content_hash) return reject(WriteRejectionCode.IdentityConflict, "Commit ID already has different content.");
    return { status: WriteStatus.AlreadyCommitted, commit_id: draft.commit_id, receipt: prior.receipt };
  }
  private settlementConflict(draft: SimulationBusinessCommit): CommitRejection | null {
    if (draft.settlement_keys.some((key) => this.settlements.has(key) || this.startupLedger.has(key) || this.visionLedger.has(key) || this.segmentLedger.has(key) || this.refillLedger.has(key))) {
      return reject(WriteRejectionCode.IdentityConflict, "Settlement identity already committed.");
    }
    return null;
  }
  private replacementConflict(draft: SimulationBusinessCommit): CommitRejection | null {
    const keys = new Set<string>();
    const result = "action_result" in draft.payload ? draft.payload.action_result : null;
    for (const change of draft.changes) {
      const entity = change.replacement, key = entityKey(change);
      if (keys.has(key) || change.entity_id !== entity.entity_id) {
        return reject(WriteRejectionCode.IdentityConflict, "Entity replacement identities do not match.");
      }
      keys.add(key);
      const task_id = draft.event_type === JournalEventType.RecoveryCommitted ? entity.entity_id : "task_id" in draft.correlation ? draft.correlation.task_id : undefined;
      if (!replacementReferencesMatch(entity, task_id, result)) {
        const message = entity.entity_kind === EntityKind.Task ? "Task entity or action references do not match."
          : "Device or inventory value identity does not match.";
        return reject(WriteRejectionCode.IdentityConflict, message);
      }
    }
    return null;
  }
  private simulationLiquidConflict(draft: SimulationBusinessCommit): CommitRejection | null {
    if (draft.event_type !== JournalEventType.SimulationLiquidReset) return null;
    if (this.simulationLiquidGenerations.has(simulationLiquidGenerationKey(draft)) || !simulationLiquidResetMatches(this.entities, this.unfinishedTaskIds(), draft)) {
      return reject(WriteRejectionCode.IdentityConflict, "Simulation liquid reset does not match its current session and entities.");
    }
    return null;
  }
  private waterLifecycleConflict(draft: SimulationBusinessCommit): CommitRejection | null {
    if (draft.event_type === JournalEventType.WaterLifecycleCommitted && !waterLifecycleMatches({ entities: this.entities, anchors: this.positionAnchors }, draft)) {
      return reject(WriteRejectionCode.IdentityConflict, "Water lifecycle does not match its current entities or position anchor.");
    }
    return null;
  }
  private addLifecycleConflict(draft: SimulationBusinessCommit): CommitRejection | null {
    if (draft.event_type === JournalEventType.AddLifecycleCommitted && !addLifecycleMatches(this.entities, draft)) {
      return reject(WriteRejectionCode.IdentityConflict, "Add lifecycle does not match its current task, device and source inventory.");
    }
    return null;
  }
  private pumpConflict(draft: SimulationBusinessCommit): CommitRejection | null {
    if (isCleanParallelEffect(draft) && !cleanParallelEffectMatches({ entities: this.entities, settlements: this.settlements, facts: this.facts }, draft)) {
      return reject(WriteRejectionCode.IdentityConflict, "Clean parallel effect does not match its durable reservation and facts.");
    }
    if (isIntakePumpEffect(draft) && !intakePumpEffectMatches({ entities: this.entities, settlements: this.settlements, facts: this.facts }, draft)) {
      return reject(WriteRejectionCode.IdentityConflict, "Intake pump effect does not match its durable reservation and facts.");
    }
    if (isPumpEffect(draft) && !pumpEffectMatches({ entities: this.entities, settlements: this.settlements, facts: this.facts }, draft)) {
      return reject(WriteRejectionCode.IdentityConflict, "Pump effect does not match its durable reservation and facts.");
    }
    return null;
  }
  private shakeCompletionConflict(draft: SimulationBusinessCommit): CommitRejection | null {
    if (draft.event_type === JournalEventType.ShakeLifecycleCommitted && !shakeCompletionMatches({ entities: this.entities, anchors: this.positionAnchors, settlements: this.settlements }, draft)) {
      return reject(WriteRejectionCode.IdentityConflict, "Shake completion does not match the final durable return and current entities.");
    }
    return null;
  }
  private cleanCompletionConflict(draft: SimulationBusinessCommit): CommitRejection | null {
    if (isCleanCompletion(draft) && !cleanCompletionMatches(this.entities, draft)) {
      return reject(WriteRejectionCode.IdentityConflict, "Clean completion does not match the current task and device.");
    }
    return null;
  }
  private cleanCycleConflict(draft: SimulationBusinessCommit): CommitRejection | null {
    if (isCleanCycle(draft) && !cleanCycleMatches(this.entities, draft)) {
      return reject(WriteRejectionCode.IdentityConflict, "Clean cycle does not match its current task, device and source inventory.");
    }
    return null;
  }
  private dropwiseLifecycleConflict(draft: SimulationBusinessCommit): CommitRejection | null {
    if (draft.event_type === JournalEventType.DropwiseLifecycleCommitted && !dropwiseLifecycleMatches(this.entities, draft)) {
      return reject(WriteRejectionCode.IdentityConflict, "Dropwise lifecycle does not match the current task, device and source inventory.");
    }
    return null;
  }
  private startupLifecycleConflict(draft: SimulationBusinessCommit): CommitRejection | null {
    if (draft.event_type === JournalEventType.StartupLifecycleCommitted && !this.startupLedger.matches(this.entities, this.facts, draft)) {
      return reject(WriteRejectionCode.IdentityConflict, "Startup lifecycle does not match the current entities, original reservation and durable facts.");
    }
    return null;
  }
  private titrationLifecycleConflict(draft: SimulationBusinessCommit): CommitRejection | null {
    if (draft.event_type === JournalEventType.TitrationLifecycleCommitted && !titrationLifecycleMatches({ entities: this.entities, facts: this.facts, windows: this.visionLedger, segments: this.segmentLedger, refills: this.refillLedger, anchors: this.positionAnchors }, draft)) {
      return reject(WriteRejectionCode.IdentityConflict, "Titration lifecycle does not match the current task, device, inventory and fixed resources.");
    }
    return null;
  }
  private segmentConflict(draft: SimulationBusinessCommit): CommitRejection | null {
    if (isTitrationSegmentEffect(draft) && this.refillLedger.read(draft.payload.request.request_id) !== null)
      return reject(WriteRejectionCode.IdentityConflict, "Finite segment request is already registered for refill.");
    if (isTitrationSegmentEffect(draft) && !this.segmentLedger.matches({ entities: this.entities, facts: this.facts, windows: this.visionLedger }, draft))
      return reject(WriteRejectionCode.IdentityConflict, "Finite segment does not match its private window, reservation and durable facts.");
    return null;
  }
  private lifecycleConflict(draft: SimulationBusinessCommit): CommitRejection | null {
    if (draft.event_type === JournalEventType.TaskControlCommitted && draft.payload.operation === TaskCommitOperation.Lock) {
      return taskFaultMatches(this.entities, this.facts, draft) ? null
        : reject(WriteRejectionCode.IdentityConflict, "Task lock does not match the registered operation and durable terminal fact.");
    }
    if (draft.event_type === JournalEventType.BudgetRevisionCommitted && !this.budgetRevisionMatches(draft)) {
      return reject(WriteRejectionCode.IdentityConflict, "Budget revision does not match the paused task and current device.");
    }
    if (draft.event_type === JournalEventType.VisionContextCommitted && !this.visionLedger.matchesWindow(this.entities, this.segmentLedger, (request, operation) => this.readRefillWindowBasis(request, operation), draft))
      return reject(WriteRejectionCode.IdentityConflict, "Vision window does not match its latest durable readiness and current entities.");
    if (!uvControlMatches(this.entities, this.facts, draft) || !titrationControlMatches(this.entities, this.facts, draft)
      || !waterControlMatches(this.entities, this.facts, draft) || !deviceBoundaryControlMatches(this.entities, this.facts, draft))
      return reject(WriteRejectionCode.IdentityConflict, "Task control does not match the current action and durable evidence.");
    return this.segmentConflict(draft) ?? this.startupLifecycleConflict(draft) ?? this.dropwiseLifecycleConflict(draft) ?? this.titrationLifecycleConflict(draft);
  }
  private budgetRevisionMatches(draft: TitrationBudgetRevisionCommit): boolean {
    const { input, device_id, expected_device_version, new_pause_id, now_ms } = draft.payload;
    const task = this.readTask(input.task_id), device = this.readDevice(device_id);
    const binding = this.visionLedger.readLatest(input.task_id)?.ready.binding;
    if (!task || !device || device.version !== expected_device_version || binding?.device_id !== device_id
      || binding.action_id !== draft.correlation.action_id || binding.plan_revision !== input.expected_plan_revision) return false;
    const { purpose, session_id, request_id, operation_id } = draft.correlation;
    const identity = { purpose, session_id, request_id, operation_id, commit_id: draft.commit_id, new_pause_id, now_ms };
    try {
      const resume = draft.payload.resume;
      if (resume) {
        return this.visionLedger.canRecordAtomicWindow(resume.ready.binding.binding_id, resume.dose_epoch)
          && sameValue(draft, prepareAtomicBudgetRevision({ task, device }, input, { ...identity, dose_epoch: resume.dose_epoch }, resume.ready));
      }
      return sameValue(draft, prepareTitrationBudgetRevision({ task, device }, input, identity));
    } catch { return false; }
  }
  private domainConflict(draft: SimulationBusinessCommit): CommitRejection | null {
    if (isCleanWait(draft) && !cleanWaitMatches(this.entities, draft)) {
      return reject(WriteRejectionCode.IdentityConflict, "Clean wait does not match its original deadline and current dependencies.");
    }
    if (isPositionAdvance(draft) && !positionAdvanceMatches(this.entities, draft)) {
      return reject(WriteRejectionCode.IdentityConflict, "Zero position advance does not match current task and device.");
    }
    if (draft.event_type === JournalEventType.TaskPositionRefreshed && !positionQueryMatches({ entities: this.entities, facts: this.facts, anchors: this.positionAnchors }, draft)) {
      return reject(WriteRejectionCode.IdentityConflict, "Task position query does not match its prior settlement and durable facts.");
    }
    if (draft.event_type === JournalEventType.DeviceStateCommitted && !deviceStateMatches(this.entities, this.facts, draft)) {
      return reject(WriteRejectionCode.IdentityConflict, "Device state does not match the current durable query.");
    }
    if (draft.event_type === JournalEventType.RecoveryCommitted && !recoveryMatches(this.entities, draft)) {
      return reject(WriteRejectionCode.IdentityConflict, "Recovery changes do not match the committed state.");
    }
    if (draft.event_type === JournalEventType.SimulationInitialized && !this.initializationMatches(draft)) {
      return reject(WriteRejectionCode.IdentityConflict, "Simulation initialization identities or evidence do not match.");
    }
    if (isValveEffect(draft) && !valveEffectMatches({ entities: this.entities, settlements: this.settlements, facts: this.facts }, draft)) {
      return reject(WriteRejectionCode.IdentityConflict, "Valve effect does not match its durable reservation and facts.");
    }
    if (isPositionEffect(draft) && !positionEffectMatches({ entities: this.entities, settlements: this.settlements, facts: this.facts }, draft)) {
      return reject(WriteRejectionCode.IdentityConflict, "Position effect does not match its durable reservation and facts.");
    }
    if (isDeviceEffect(draft) && !effectMatches({ entities: this.entities, settlements: this.settlements, facts: this.facts }, draft)) {
      return reject(WriteRejectionCode.IdentityConflict, "Effect reservation or durable fact identities do not match.");
    }
    return this.lifecycleConflict(draft);
  }
  private versionConflict(draft: SimulationBusinessCommit): CommitRejection | null {
    const creation = draft.event_type === JournalEventType.TaskAccepted || draft.event_type === JournalEventType.SimulationInitialized;
    for (const change of draft.changes) {
      const current = this.entities.get(entityKey(change));
      if (creation) {
        if (current) return reject(WriteRejectionCode.VersionConflict, "Entity already exists.");
      } else if (!current || current.version !== change.expected_version || change.replacement.version !== current.version + 1) {
        return reject(WriteRejectionCode.VersionConflict, "Entity storage version does not match.");
      }
    }
    return null;
  }
  private effectBefore(draft: SimulationPositionEffectDraft | SimulationValveEffectDraft | SimulationPumpEffectDraft | SimulationIntakePumpDraft | SimulationCleanParallelDraft): EffectBefore | IntakePumpBefore | CleanParallelBefore | null {
    const task = this.entities.get(`task/${draft.changes[0].entity_id}`), device = this.entities.get(`device/${draft.changes[1].entity_id}`);
    if (task?.entity_kind !== EntityKind.Task || device?.entity_kind !== EntityKind.Device) return null;
    if (isCleanParallelEffect(draft)) return { task, device, inventories: [...this.entities.values()].filter(entity => entity.entity_kind === EntityKind.Inventory) };
    if (isIntakePumpEffect(draft)) {
      const inventory = this.entities.get(`inventory/${draft.changes[2].entity_id}`);
      return inventory?.entity_kind === EntityKind.Inventory ? { task, device, inventory } : null;
    }
    return { task, device };
  }
  private publish({ draft, content_hash }: CommitSnapshot, entities: Map<string, SimulationBusinessEntity>, receipt: DurableReceipt, before: EffectBefore | IntakePumpBefore | CleanParallelBefore | null): void {
    const commits = new Map(this.commits), settlements = new Map(this.settlements);
    commits.set(draft.commit_id, { content_hash, receipt });
    if (isDeviceEffect(draft)) {
      for (const key of draft.settlement_keys) settlements.set(key, { draft, receipt });
    }
    if (isPositionEffect(draft)) {
      for (const key of draft.settlement_keys) settlements.set(key, { draft, receipt, position_before: before });
    }
    if (isValveEffect(draft)) {
      for (const key of draft.settlement_keys) settlements.set(key, { draft, receipt, valve_before: before });
    }
    if (isPumpEffect(draft)) {
      for (const key of draft.settlement_keys) settlements.set(key, { draft, receipt, pump_before: before });
    }
    if (isIntakePumpEffect(draft)) {
      for (const key of draft.settlement_keys) settlements.set(key, { draft, receipt, intake_before: before && "inventory" in before ? before : null });
    }
    if (isCleanParallelEffect(draft)) {
      for (const key of draft.settlement_keys) settlements.set(key, { draft, receipt, parallel_before: before && "inventories" in before ? before : null });
    }
    const positionAnchors = new Map(this.positionAnchors);
    const anchor = publishedPositionAnchor(draft, entities, receipt) ?? resumedPositionAnchor(draft, this.entities, this.positionAnchors);
    if (anchor) positionAnchors.set(anchor.task.entity_id, anchor);
    this.startupLedger.remember(this.entities, draft, receipt);
    this.publishVisionIndexes(draft, receipt);
    this.publishReconciliationBasis(draft, entities, receipt);
    this.entities = entities;
    this.commits = commits;
    this.settlements = settlements;
    this.positionAnchors = positionAnchors;
    if (draft.event_type === JournalEventType.SimulationLiquidReset) {
      const generations = new Set(this.simulationLiquidGenerations); generations.add(simulationLiquidGenerationKey(draft)); this.simulationLiquidGenerations = generations;
    }
  }

  private publishVisionIndexes(draft: SimulationBusinessCommit, receipt: DurableReceipt): void {
    this.segmentLedger.remember(this.entities, this.visionLedger, draft, receipt);
    this.refillLedger.remember(draft, receipt);
    if (draft.event_type === JournalEventType.VisionContextCommitted) this.visionLedger.rememberWindow(draft, receipt);
    if (draft.event_type === JournalEventType.BudgetRevisionCommitted && isAtomicBudgetRevision(draft)) {
      this.visionLedger.rememberAtomicWindow(projectAtomicBudgetWindow(draft), draft.payload.resume.ready, receipt);
    }
    if (isFinalReviewStart(draft)) this.visionLedger.rememberFinalReview(draft, receipt);
    if (isCompletedFinalReview(draft)) this.visionLedger.rememberEndpoint(draft, receipt);
  }

  private publishReconciliationBasis(draft: SimulationBusinessCommit, entities: ReadonlyMap<string, SimulationBusinessEntity>, receipt: DurableReceipt): void {
    if (draft.event_type === JournalEventType.SimulationInitialized) this.reconciliation.initialize(draft.payload.snapshot);
    this.reconciliation.remember(entities, receipt);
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

}
