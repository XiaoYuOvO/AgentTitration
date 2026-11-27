import { CalibrationEvidenceKind, CalibrationEvidenceSchema, type CalibrationEvidence } from "../../../../contracts/src/calibration-disposition.js";
import { TaskSubmissionReceipts } from "./task-submission-receipts.js";
import { fieldHandoverMatches } from "./field-handover.js";
import { readCalibrationAttempts, readSyringeZero, xyHomeEvents } from "./calibration-journal.js";
import type { VisionBinding } from "../../../../contracts/src/vision-session.js";
import { recordedRequestHash, titrationRequestHash, type RequestOperation } from "./titration-request-receipt.js";
import { isCompact } from "./journal-entity-delta.js";
import type { ArchivedRecord } from "./retention-archive.js";
import type { RecordData } from "./journal-codec.js";
import { isDropwiseDisposition, dropwiseDispositionMatches } from "./business-dropwise-disposition.js";
import type { PrunedTaskView } from "../../../../contracts/src/service-requests.js";
import { PrunedTaskViewSchema } from "../../../../contracts/src/service-requests.js";
import { SimulationBusinessEntitySchema } from "../../../../contracts/src/simulation-commit.js";
import { TitrationSegmentError } from "../../application/tasks/titration/titration-segment-context.js";
import { shakeCompletionMatches } from "./business-shake-completion.js";
import type { NativeEffect } from "./native-effect-commit.js";
import { isValveEffect, isNativeEffect, nativeEffectMatches } from "./native-effect-commit.js";
import { EntityKind } from "../../../../contracts/src/common.js";
import { TaskStatus } from "../../../../contracts/src/task-state.js";
export enum BusinessCommitPreparationStatus {
  Ready = "ready",
}
import { WriteStatus, WriteRejectionCode } from "../../../../contracts/src/journal.js";
import { JournalEventType } from "../../../../contracts/src/journal-schema.js";
import { EffectCommitPhase, SimulationEffectOperation, singleMemberSettlementKey } from "../../../../contracts/src/simulation-commit.js";
import { StateCertainty } from "../../../../contracts/src/physical-state.js";
import { PhysicalBasis } from "../../../../contracts/src/inventory.js";
import { createHash } from "node:crypto";
import type { Static } from "@sinclair/typebox";
import type { ActionResult } from "../../../../contracts/src/action-decision.js";
import type { DeepReadonly } from "../../../../contracts/src/common.js";
import { FactDraftSchema } from "../../../../contracts/src/device-observation.js";
import type { SimulationInventoryEntity } from "../../../../contracts/src/inventory.js";
import type { CommitResult, DurableReceipt } from "../../../../contracts/src/journal.js";
import type { SimulationBusinessDraft, SimulationBusinessEntity, SimulationEffectDraft, SimulationInitializationDraft } from "../../../../contracts/src/simulation-commit.js";
import type { SimulationDeviceEntity } from "../../../../contracts/src/simulation-device.js";
import type { SimulationTaskEntity } from "../../../../contracts/src/simulation-task.js";
import { createValidator } from "../../../../contracts/src/validation.js";
import { canonicalJson } from "./canonical-json.js";
import { effectMatches } from "./business-effect-matching.js";
import { hasTaskUnitRegistration, uvControlMatches } from "./business-uv-control-matching.js";
import { DeviceStateOperation } from "../../../../contracts/src/device-state-commit.js";
import { taskFaultMatches } from "./business-task-fault-matching.js";
import { positionQueryMatches } from "./business-position-query-matching.js";
import { titrationLifecycleMatches } from "./business-titration-lifecycle-matching.js";
import { titrationControlMatches } from "./business-titration-control-matching.js";
import { waterControlMatches } from "./business-water-control-matching.js";
import { deviceBoundaryControlMatches } from "./business-shake-control-matching.js";
import { matchesBudgetChanges } from "./business-budget-revision.js";
import { isAtomicBudgetRevision, projectAtomicBudgetWindow } from "../../application/tasks/core/prepare-atomic-budget-revision.js";
import type { TitrationBudgetRevisionDraft } from "../../../../contracts/src/titration-budget-revision.js";
import { immutableCopy } from "../../domain/collections.js";
import { ValidatedTaskDefinition } from "../../domain/validated-task.js";
import { StartupLifecycleLedger } from "./business-startup-lifecycle-ledger.js";
import { TitrationVisionState } from "./vision-ready-ledger.js";
import { ReconciliationCaseLedger } from "./reconciliation-case-ledger.js";
import type { ReconciliationScope } from "../../../../contracts/src/reconciliation-query.js";
import type { ReconciliationSubmitInput } from "../../../../contracts/src/reconciliation-submit.js";
import { LabExportReceiptSchema, type LabExportReceipt } from "../../../../contracts/src/lab-data-export.js";
import type { LabCommitDraft } from "../../../../contracts/src/lab-data-commit.js";
import { prepareLabInventories } from "./lab-inventory-ledger.js";
import { LabCatalogLedger } from "./lab-catalog-ledger.js";
import { VisionResultLedger } from "./vision-result-ledger.js";
import type { VisionResultPayload } from "../../../../contracts/src/vision-result.js";
import { VisionArtifactLedger } from "./vision-artifact-ledger.js";
import type { VisionArtifact } from "../../../../contracts/src/vision-artifact.js";
import { currentVisionAction, prepareVisionResult } from "../../domain/vision-result.js";
import { sameVisionScope } from "../../domain/vision-binding.js";
import { VisionProjectLedger } from "./vision-project-ledger.js";
import { TitrationSegmentLedger } from "./titration-segment-ledger.js";
import { TitrationRefillLedger } from "./titration-refill-ledger.js";
import { isConfirmedTitrationEndpoint, TitrationLifecycleOperation } from "../../../../contracts/src/titration-lifecycle-commit.js";
import type { SavedTitrationEndpoint, TitrationFinalReviewStartDraft } from "../../../../contracts/src/titration-lifecycle-commit.js";
import { isTitrationRefill } from "../../application/tasks/titration/titration-refill-commit.js";
import { isTitrationSegmentEffect } from "../../application/tasks/titration/titration-segment-effect-draft.js";
import type { VisionReady } from "../../../../contracts/src/vision-session.js";
import type { VisionReadyObservationDraft } from "../../../../contracts/src/vision-ready-observation.js";
import { AddLifecycleOperation } from "../../../../contracts/src/add-lifecycle-commit.js";
import { DropwiseLifecycleOperation } from "../../../../contracts/src/dropwise-lifecycle-commit.js";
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
export const validateSimulationFact = createValidator(FactDraftSchema);
export type DurableFactDraft = DeepReadonly<Static<typeof FactDraftSchema>>;
export type CommitRejection = Extract<CommitResult, { status: "rejected" }>;
export type BusinessRecordIdentity = Readonly<{ event_id: string; previous: Readonly<{ record_seq: number; record_hash: string }> | null }>;
export type CommitSnapshot = Readonly<{ draft: SimulationBusinessDraft; content_hash: string; record_identity: BusinessRecordIdentity | null;
  accepted_definition?: ValidatedTaskDefinition }>;
type CommitEntry = Readonly<{ content_hash: string; receipt: DurableReceipt; request_hash?: string }>;
export type PublishedSettlement = Readonly<{ draft: SimulationEffectDraft; receipt: DurableReceipt }>;
export type EffectBefore = Readonly<{ task: SimulationTaskEntity; device: SimulationDeviceEntity }>;
export type PublishedEffectSettlement = PublishedSettlement | Readonly<{ draft: NativeEffect; receipt: DurableReceipt; before: EffectBefore | null }>;
export type DurableFact = Readonly<{ draft: DurableFactDraft; receipt: DurableReceipt; service_instance_id: string }>;
type AlreadyCommitted = Extract<CommitResult, { status: "already_committed" }>;
export type PreparedBusinessCommit = Readonly<{
  status: BusinessCommitPreparationStatus.Ready;
  record_identity: BusinessRecordIdentity | null;
  record_draft: { event_type: SimulationBusinessDraft["event_type"]; correlation: SimulationBusinessDraft["correlation"]; payload: object };
  publish: (receipt: DurableReceipt) => void;
}>;

function reject(code: CommitRejection["code"], message: string): CommitRejection {
  return { status: WriteStatus.Rejected, code, message };
}
function entityKey(entity: { entity_kind: string; entity_id: string }): string {
  return `${entity.entity_kind}/${entity.entity_id}`;
}
function taskReferencesInventory(draft: SimulationBusinessDraft, id: string, version: number): boolean {
  const replacement = draft.changes.find(change => change.entity_kind === EntityKind.Task)?.replacement;
  return replacement?.entity_kind === EntityKind.Task && replacement.value.progress?.dependency_versions.sources.some(
    source => source.inventory_id === id && source.inventory_version === version) === true;
}
export function snapshotBusinessCommit(input: unknown, simulation = false): CommitSnapshot {
  const text = canonicalJson(input);
  const copy: unknown = JSON.parse(text);
  const checked = validateBusinessCommit(copy, simulation);
  if (!checked.valid) throw new Error("Invalid closed business commit.");
  return snapshotVerifiedCommit(checked.value, text);
}
const transferCompletions: ReadonlySet<JournalEventType> = new Set([JournalEventType.WaterLifecycleCommitted, JournalEventType.AddLifecycleCommitted, JournalEventType.DropwiseLifecycleCommitted]);
const titrationRecordOperations: ReadonlySet<TitrationLifecycleOperation> = new Set([TitrationLifecycleOperation.ResolveFinalReview, TitrationLifecycleOperation.RecordVisionControl, TitrationLifecycleOperation.Complete]);
function completionIdentity(draft: SimulationBusinessDraft): string | null {
  if (!("completion_event_id" in draft.payload)) return null;
  if (draft.event_type === JournalEventType.ShakeLifecycleCommitted || (draft.event_type === JournalEventType.EffectCommitted && draft.payload.operation === SimulationEffectOperation.CleanComplete))
    return draft.payload.completion_event_id;
  return transferCompletions.has(draft.event_type) ? draft.payload.completion_event_id : null;
}
function recordIdentity(draft: SimulationBusinessDraft): BusinessRecordIdentity | null {
  if (draft.event_type === JournalEventType.RecoveryCommitted)
    return { event_id: draft.payload.recovery_event_id, previous: { ...draft.payload.previous_boundary } };
  if (draft.event_type === JournalEventType.SimulationLiquidReset) return { event_id: draft.payload.reset_event_id, previous: null };
  if (isDropwiseDisposition(draft) || (draft.event_type === JournalEventType.BudgetRevisionCommitted && isAtomicBudgetRevision(draft)))
    return { event_id: draft.commit_id, previous: null };
  if (draft.event_type === JournalEventType.TitrationLifecycleCommitted && titrationRecordOperations.has(draft.payload.operation))
    return { event_id: draft.commit_id, previous: null };
  const id = completionIdentity(draft);
  return id === null ? null : { event_id: id, previous: null };
}
export function storedBusinessDraft(record: RecordData, event_type: SimulationBusinessDraft["event_type"]): SimulationBusinessDraft {
  const fields: Record<string, unknown> = { ...record.payload };
  const { commit_id, input_event_ids, settlement_keys, changes, ...payload } = fields;
  return { event_type, correlation: record.correlation, commit_id, input_event_ids, settlement_keys, changes, payload } as SimulationBusinessDraft;
}
export function snapshotVerifiedCommit(draft: SimulationBusinessDraft, text = canonicalJson(draft)): CommitSnapshot {
  const record_identity = recordIdentity(draft);
  return { draft, record_identity, content_hash: createHash("sha256").update(text, "utf8").digest("hex") };
}
function replacementReferencesMatch(entity: SimulationBusinessEntity, task_id: string | undefined, result: ActionResult | null): boolean {
  if (entity.entity_kind === EntityKind.Task) return taskReferencesMatch(entity, task_id, result);
  return entity.entity_id === (entity.entity_kind === EntityKind.Device ? entity.value.device_id : entity.value.source_id);
}
function isFinalReviewStart(draft: SimulationBusinessDraft): draft is TitrationFinalReviewStartDraft {
  return draft.event_type === JournalEventType.TitrationLifecycleCommitted && draft.payload.operation === TitrationLifecycleOperation.BeginFinalReview;
}
function isTitrationEndpoint(draft: SimulationBusinessDraft): draft is SavedTitrationEndpoint["commit"] {
  return draft.event_type === JournalEventType.TitrationLifecycleCommitted
    && (draft.payload.operation === TitrationLifecycleOperation.ResolveFinalReview || draft.payload.operation === TitrationLifecycleOperation.RecordVisionControl)
    && isConfirmedTitrationEndpoint(draft as SavedTitrationEndpoint["commit"]);
}
function isDeviceEffect(draft: SimulationBusinessDraft): draft is SimulationEffectDraft {
  return draft.event_type === JournalEventType.EffectCommitted && draft.payload.operation === TaskCommitOperation.Advance
    && (draft.payload.phase === EffectCommitPhase.Reserve || draft.payload.phase === EffectCommitPhase.Settle);
}

const validStoredEntity = createValidator(SimulationBusinessEntitySchema), validPrunedTask = createValidator(PrunedTaskViewSchema);

export class BusinessCommitState {
  visionArtifacts = new VisionArtifactLedger();
  acceptsVisionArtifact(binding: VisionBinding, artifact: VisionArtifact) {
    const task = this.peekTask(binding.task_id);
    return task !== null && currentVisionAction(task.value, binding) &&
      sameVisionScope(this.readLatestVisionReady(binding.task_id)?.ready.binding ?? null, binding) && this.visionArtifacts.accepts(binding, artifact);
  }
  visionResults = new VisionResultLedger();
  prepareVisionResult(binding: VisionBinding, progress_seq: number, result: VisionResultPayload["result"]) {
    const task = this.peekTask(binding.task_id), ready = this.readLatestVisionReady(binding.task_id);
    if (!task || !sameVisionScope(ready?.ready.binding ?? null, binding)) return;
    return prepareVisionResult(task.value, binding, progress_seq, result, this.visionResults.previous(binding.task_id, binding.action_id));
  }
  readonly taskReceipts = new TaskSubmissionReceipts();
  labCatalog = LabCatalogLedger.empty();
  private calibrationEvidence = new Map<string, CalibrationEvidence>();
  calibrationReviews() { return [...this.calibrationEvidence.values()]; }
  private reviewKey(evidence: CalibrationEvidence) {
    if (evidence.kind === CalibrationEvidenceKind.Incident) return evidence.incident.original_request_id;
    return evidence.kind === CalibrationEvidenceKind.EmptyLimit ? evidence.device_id : evidence.operation_id;
  }
  prepareCalibrationEvidence(evidence: CalibrationEvidence) {
    if (!this.devices.has(evidence.device_id)) throw new Error("校准处置设备身份不符。");
    const key = this.reviewKey(evidence), prior = this.calibrationEvidence.get(key);
    if (evidence.kind === CalibrationEvidenceKind.Incident && evidence.incident.revision !==
      (prior?.kind === CalibrationEvidenceKind.Incident ? prior.incident.revision : 0) + 1) throw new Error("校准处置版本不连续。");
    const frozen = immutableCopy(evidence);
    return () => this.calibrationEvidence.set(key, frozen);
  }
  inventoryRevision = 0;
  unsettledInventoryIds(): string[] {
    return [...this.inventories.values()].filter(({ value }) => value.reserved.numerator !== "0" || value.unresolved_effects.length > 0)
      .map(entity => entity.entity_id);
  }
  prepareLabCommit(payload: LabCommitDraft["payload"]): () => void {
    const next = this.labCatalog.apply(payload);
    const replacements = payload.execution_inventory ? prepareLabInventories(payload.changes, this.devices.values().next().value, this.inventories) : [];
    return () => {
      for (const entity of replacements) this.indexEntity(entity);
      this.labCatalog = next;
    };
  }
  private labExports = new Map<string, LabExportReceipt>();
  readLabExport(id: string): LabExportReceipt | undefined { return structuredClone(this.labExports.get(id.toLowerCase())); }
  registerLabExport(receipt: LabExportReceipt): void {
    const key = receipt.export_id.toLowerCase();
    if (this.labExports.has(key)) throw new Error("Duplicate lab export.");
    this.labExports.set(key, structuredClone(receipt));
  }
  private prunedTasks = new Map<string, PrunedTaskView>();
  private retiredSettlements = new Set<string>();
  readPrunedTask(id: string) { return this.prunedTasks.get(id) ?? null; }

  expiredTasks(cutoff: number): PrunedTaskView[] {
    if (![...this.tasks.values()].some(task => task.value.finished_at && Date.parse(task.value.finished_at) <= cutoff)) return [];
    const open = this.reconciliation.read(this.entities, this.facts.values());
    const protectedIds = new Set(open?.tasks.map(task => task.task_id));
    for (const op of open?.operations ?? []) if (op.task_id) protectedIds.add(op.task_id);
    const affected = new Set([...this.devices.values(), ...this.inventories.values()].flatMap(e => e.value.unresolved_effects));
    for (const id of affected) {
      for (const fact of this.operationFacts(id).values()) if (fact.draft.correlation.task_id) protectedIds.add(fact.draft.correlation.task_id);
      for (const settlement of this.settlements.values()) if (settlement.draft.correlation.operation_id === id) protectedIds.add(settlement.draft.correlation.task_id);
    }
    return [...this.tasks.values()].flatMap(({ value }) => {
      const { task_id, status, finished_at } = value;
      if (status !== TaskStatus.Succeeded && status !== TaskStatus.Failed && status !== TaskStatus.Cancelled
        && !(status === TaskStatus.Interrupted && this.reconciliation.isResolvedTask(task_id))) return [];
      if (!finished_at || Date.parse(finished_at) > cutoff || value.pause?.locked || value.inflight_unit
        || protectedIds.has(task_id) || value.budgets.some(b => b.reserved_steps !== "0")) return [];
      return [{ task_id, status, finished_at, pruned: true as const }];
    });
  }

  checkpoint(expired: readonly PrunedTaskView[]) {
    const ids = new Set(expired.map(t => t.task_id)), retired = new Set(this.retiredSettlements);
    const settlements = [...this.settlements].filter(([key, entry]) => {
      if (!ids.has(entry.draft.correlation.task_id)) return true;
      retired.add(key); return false;
    });
    const requiredFacts = new Set<string>();
    function collectReferences(value: unknown): void {
      if (value && typeof value === "object") for (const [key, item] of Object.entries(value)) {
        if ((key === "evidence_ids" || key === "input_event_ids") && Array.isArray(item)) for (const id of item) requiredFacts.add(id);
        else if ((key === "event_id" || key.endsWith("_event_id")) && typeof item === "string") requiredFacts.add(item);
        else collectReferences(item);
      }
    }
    const entities = [...this.entities.values()].filter(e => e.entity_kind !== EntityKind.Task || !ids.has(e.entity_id));
    for (const entity of entities) collectReferences(entity);
    const requiredOperations = new Set<string>();
    for (const fact of this.facts.values()) if (requiredFacts.has(fact.receipt.event_id)
      || (fact.draft.event_type === JournalEventType.DeviceObservation && requiredFacts.has(fact.draft.payload.evidence_id))) {
      requiredOperations.add(fact.draft.payload.operation_id);
    }
    const facts = [...this.facts.values()].filter(f => !ids.has(f.draft.correlation.task_id ?? "") || requiredOperations.has(f.draft.payload.operation_id));
    return { entities, facts, settlements, taskReceipts: this.taskReceipts.checkpoint(), commits: [...this.commits], retiredSettlements: [...retired],
      prunedTasks: [...this.prunedTasks.values(), ...expired], positionAnchors: [...this.positionAnchors].filter(([id]) => !ids.has(id)),
      simulationLiquidGenerations: [...this.simulationLiquidGenerations], visionProjects: this.visionProjects.checkpoint(), visionResults: this.visionResults.checkpoint(ids), visionArtifacts: this.visionArtifacts.checkpoint(ids), labCatalog: this.labCatalog.checkpoint(), labExports: [...this.labExports.values()], calibrationEvidence: this.calibrationReviews(),
      startup: this.startupLedger.checkpoint(ids), vision: this.visionLedger.checkpoint(ids),
      segments: this.segmentLedger.checkpoint(ids), refills: this.refillLedger.checkpoint(ids), reconciliation: this.reconciliation.checkpoint(ids) };
  }

  restore(saved: ReturnType<BusinessCommitState["checkpoint"]>): void {
    for (const value of saved.entities) {
      const checked = validStoredEntity(value);
      if (!checked.valid || this.entities.has(entityKey(value))) throw new Error("Invalid baseline entity.");
      const entity = checked.value.entity_kind === EntityKind.Task ? ValidatedTaskDefinition.capturePublished(checked.value)?.task : checked.value;
      if (!entity) throw new Error("Invalid baseline task definition.");
      this.indexEntity(entity);
    }
    this.taskReceipts.restore(saved.taskReceipts);
    for (const task of saved.prunedTasks) {
      if (!validPrunedTask(task).valid || this.tasks.has(task.task_id) || this.prunedTasks.has(task.task_id)) throw new Error("Invalid pruned task summary.");
      this.prunedTasks.set(task.task_id, Object.freeze(task));
    }
    for (const fact of saved.facts) this.rememberDurableFact(fact.draft, fact.receipt, fact.service_instance_id);
    this.commits = new Map(saved.commits); this.settlements = new Map(saved.settlements);
    this.retiredSettlements = new Set(saved.retiredSettlements); this.positionAnchors = new Map(saved.positionAnchors);
    this.simulationLiquidGenerations = new Set(saved.simulationLiquidGenerations); this.visionProjects = VisionProjectLedger.restore(saved.visionProjects);
    this.visionResults.restore(saved.visionResults);
    if (saved.visionArtifacts !== undefined) this.visionArtifacts.restore(saved.visionArtifacts);
    this.labCatalog = LabCatalogLedger.restore(saved.labCatalog);
    const validateReview = createValidator(CalibrationEvidenceSchema);
    for (const record of saved.calibrationEvidence ?? []) {
      if (!validateReview(record).valid || !this.devices.has(record.device_id)) throw new Error("校准处置基线无效。");
      this.calibrationEvidence.set(this.reviewKey(record), immutableCopy(record));
    }
    const validateExport = createValidator(LabExportReceiptSchema);
    for (const receipt of saved.labExports) {
      if (!validateExport(receipt).valid) throw new Error("Invalid lab export checkpoint.");
      this.registerLabExport(receipt);
    }
    this.startupLedger.restore(saved.startup); this.visionLedger.restore(saved.vision);
    this.segmentLedger.restore(saved.segments); this.refillLedger.restore(saved.refills); this.reconciliation.restore(saved.reconciliation);
  }
  private readonly tasks = new Map<string, SimulationTaskEntity>();
  private readonly devices = new Map<string, SimulationDeviceEntity>();
  private readonly inventories = new Map<string, SimulationInventoryEntity>();
  private entities = new Map<string, SimulationBusinessEntity>();
  private commits = new Map<string, CommitEntry>();
  private settlements = new Map<string, PublishedEffectSettlement>();
  private facts = new Map<string, DurableFact>();
  private readonly factsByOperation = new Map<string, Map<string, DurableFact>>();
  private readonly inflightTasks = new Set<string>();
  private positionAnchors = new Map<string, PositionAnchor>();
  private simulationLiquidGenerations = new Set<string>();
  private startupLedger = new StartupLifecycleLedger();
  private visionLedger = new TitrationVisionState();
  visionProjects = new VisionProjectLedger();
  private reconciliation = new ReconciliationCaseLedger();

  readReconciliation(reconciliation_id?: string, service_instance_id?: string) {
    return this.reconciliation.read(this.entities, this.facts.values(), reconciliation_id, service_instance_id);
  }
  listReconciliations(scope: ReconciliationScope) { return this.reconciliation.summaries(this.entities, this.facts.values(), scope); }
  checkReconciliation(input: ReconciliationSubmitInput, service_instance_id: string) {
    return this.reconciliation.check(input, this.entities, this.facts, service_instance_id);
  }
  prepareReconciliation(input: ReconciliationSubmitInput, service_instance_id: string) {
    const apply = this.reconciliation.prepare(input, this.entities, this.facts, service_instance_id);
    if (!apply) return null;
    return (receipt: DurableReceipt, recorded_at: string) => {
      const entities = apply(receipt, recorded_at);
      if (entities) {
        this.entities = entities;
        for (const entity of entities.values()) this.indexEntity(entity);
      }
    };
  }
  publishReconciliation(input: ReconciliationSubmitInput, receipt: DurableReceipt, service_instance_id: string, recorded_at: string): void {
    const publish = this.prepareReconciliation(input, service_instance_id);
    if (!publish) throw new Error("Reconciliation submission does not match the published case.");
    publish(receipt, recorded_at);
  }
  private segmentLedger = new TitrationSegmentLedger();
  private refillLedger = new TitrationRefillLedger();


  readTitrationRefill(request_id: string) { return this.refillLedger.read(request_id); }
  readRefillWindowBasis(request_id: string, operation_id: string) {
    const refill = this.refillLedger.read(request_id);
    const valve = this.settlements.get(singleMemberSettlementKey(operation_id, EffectCommitPhase.Settle));
    if (!refill || !valve || !isValveEffect(valve.draft) || valve.draft.correlation.operation_id !== operation_id) return null;
    return { refill, valve: structuredClone({ commit: valve.draft, receipt: valve.receipt }) };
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
    return [...this.tasks.values()].filter(entity => entity.value.status !== TaskStatus.Succeeded && entity.value.status !== TaskStatus.Failed && entity.value.status !== TaskStatus.Cancelled
      && !this.reconciliation.isResolvedTask(entity.entity_id))
      .map(entity => entity.entity_id).sort();
  }
  canConnectForReconciliation(deviceId: string): boolean {
    const current = this.readReconciliation();
    const occupied = this.unfinishedTaskIds();
    return current?.device_id === deviceId && occupied.length > 0 && occupied.every(id =>
      current.tasks.some(task => task.task_id === id && task.status === TaskStatus.Interrupted));
  }
  hasUnsettledDeviceWork(): boolean {
    return this.inflightTasks.size > 0 || this.unfinishedTaskIds().length > 0 || [...this.inventories.values()]
      .some(({ value }) => value.reserved.numerator !== "0" || value.unresolved_effects.length > 0);
  }
  peekTask(task_id: string) { return this.tasks.get(task_id) ?? null; }
  peekDevice(device_id: string) { return this.devices.get(device_id) ?? null; }
  peekInventory(source_id: string) { return this.inventories.get(source_id.toLowerCase()) ?? null; }
  readTask(task_id: string): SimulationTaskEntity | null {
    const entity = this.tasks.get(task_id);
    return entity ? structuredClone(entity) : null;
  }
  hasTaskUnitRegistration(task: SimulationTaskEntity, service_instance_id: string): boolean {
    return hasTaskUnitRegistration(this.operationFacts(task.value.inflight_unit?.operation_id ?? ""), task, service_instance_id);
  }

  readDevice(device_id: string): SimulationDeviceEntity | null {
    const entity = this.devices.get(device_id);
    return entity ? structuredClone(entity) : null;
  }
  readInventory(source_id: string): SimulationInventoryEntity | null {
    const entity = this.inventories.get(source_id.toLowerCase());
    return entity ? structuredClone(entity) : null;
  }
  recoveryCommit(input: RecoveryCommitRequest, previous: JournalBoundary) {
    return createRecoveryCommit(this.entities, input, previous);
  }
  fork(): BusinessCommitState {
    const copy = new BusinessCommitState();
    copy.prunedTasks = new Map(this.prunedTasks); copy.retiredSettlements = new Set(this.retiredSettlements);
    copy.commits = new Map(this.commits);
    copy.settlements = new Map(this.settlements);
    copy.facts = new Map(this.facts);
    for (const fact of copy.facts.values()) copy.indexFact(fact);
    for (const entity of this.entities.values()) copy.indexEntity(entity);
    copy.positionAnchors = new Map(this.positionAnchors);
    copy.simulationLiquidGenerations = new Set(this.simulationLiquidGenerations);
    copy.startupLedger = this.startupLedger.fork();
    copy.reconciliation = this.reconciliation.fork();
    copy.visionLedger = this.visionLedger.fork();
    copy.taskReceipts.restore(this.taskReceipts.checkpoint());
    copy.labCatalog = this.labCatalog;
    copy.calibrationEvidence = new Map(this.calibrationEvidence);
    copy.labExports = new Map(this.labExports);
    copy.visionProjects = this.visionProjects.copy();
    copy.visionResults = this.visionResults.copy();
    copy.visionArtifacts = this.visionArtifacts.copy();
    copy.segmentLedger = this.segmentLedger.fork();
    copy.refillLedger = this.refillLedger.fork();
    return copy;
  }
  acceptsFact(draft: DurableFactDraft): boolean {
    return !this.segmentLedger.withdrawnOperation(draft.payload.operation_id);
  }
  hasVisionEpoch(dose_epoch: string): boolean {
    return this.visionLedger.hasEpoch(dose_epoch);
  }
  hasCommit(commit_id: string): boolean {
    return this.commits.has(commit_id);
  }
  hasSettlementKey(key: string): boolean {
    return this.retiredSettlements.has(key) || this.settlements.has(key) || this.startupLedger.has(key)
      || this.visionLedger.has(key) || this.segmentLedger.has(key) || this.refillLedger.has(key);
  }
  stageBatchFact(draft: DurableFactDraft, receipt: DurableReceipt, service_instance_id: string): () => void {
    this.rememberDurableFact(draft, receipt, service_instance_id);
    const facts = this.factsByOperation.get(draft.payload.operation_id);
    return () => {
      this.facts.delete(receipt.event_id);
      facts?.delete(receipt.event_id);
      if (facts && facts.size === 0) this.factsByOperation.delete(draft.payload.operation_id);
    };
  }
  rememberDurableFact(draft: DurableFactDraft, receipt: DurableReceipt, service_instance_id: string): void {
    if (!this.acceptsFact(draft)) throw new Error("A withdrawn segment cannot have device facts.");
    const fact = { draft, receipt, service_instance_id };
    this.facts.set(receipt.event_id, fact);
    this.indexFact(fact);
  }
  private indexFact(fact: DurableFact): void {
    const id = fact.draft.payload.operation_id;
    const facts = this.factsByOperation.get(id) ?? new Map<string, DurableFact>();
    facts.set(fact.receipt.event_id, fact);
    this.factsByOperation.set(id, facts);
  }
  private operationFacts(operation_id: string): ReadonlyMap<string, DurableFact> {
    return this.factsByOperation.get(operation_id) ?? new Map();
  }
  calibrationAttempts() { return readCalibrationAttempts(this.facts.values()); }
  syringeZero() { return readSyringeZero(this.facts.values()); }
  xyHomeEvents(generation: string) { return xyHomeEvents(this.facts.values(), generation); }
  private indexEntity(entity: SimulationBusinessEntity): void {
    const frozen = Object.isFrozen(entity) ? entity : immutableCopy(entity);
    this.entities.set(entityKey(frozen), frozen);
    entity = frozen;
    if (entity.entity_kind === EntityKind.Device) { this.devices.set(entity.entity_id, entity); return; }
    if (entity.entity_kind === EntityKind.Inventory) { this.inventories.set(entity.entity_id.toLowerCase(), entity); this.inventoryRevision++; return; }
    this.tasks.set(entity.entity_id, entity);
    if (entity.value.inflight_unit) this.inflightTasks.add(entity.entity_id);
    else this.inflightTasks.delete(entity.entity_id);
  }

  private prepareReplacements(snapshot: CommitSnapshot): SimulationBusinessEntity[] | null {
    const replacements: SimulationBusinessEntity[] = [];
    for (const { replacement } of snapshot.draft.changes) {
      if (replacement.entity_kind !== EntityKind.Task) { replacements.push(replacement); continue; }
      const prior = this.tasks.get(replacement.entity_id);
      const fixed = prior ? ValidatedTaskDefinition.fromPublishedView(prior) : snapshot.accepted_definition;
      const captured = ValidatedTaskDefinition.capturePublished(replacement, fixed);
      if (!captured) return null;
      replacements.push(captured.task);
    }
    return replacements;
  }

  prepare(snapshot: CommitSnapshot): PreparedBusinessCommit | CommitRejection | AlreadyCommitted {
    return this.preparePublication(snapshot, draft => this.conflicts[draft.event_type](draft));
  }

  prepareCalculated(snapshot: CommitSnapshot): PreparedBusinessCommit | CommitRejection | AlreadyCommitted {
    return this.preparePublication(snapshot, draft => this.calculatedConflict(draft));
  }

  private calculatedConflict(draft: SimulationBusinessDraft): CommitRejection | null {
    if (draft.event_type === JournalEventType.VisionContextCommitted && this.visionLedger.hasEpoch(draft.payload.dose_epoch))
      return reject(WriteRejectionCode.IdentityConflict, "Dose epoch is already registered.");
    if (draft.event_type === JournalEventType.BudgetRevisionCommitted && draft.payload.resume) {
      const { ready, dose_epoch } = draft.payload.resume;
      if (!this.revisionBindingMatches(draft))
        return reject(WriteRejectionCode.IdentityConflict, "Previous vision binding does not match the budget revision.");
      if (!this.visionLedger.canRecordAtomicWindow(ready.binding.binding_id, dose_epoch))
        return reject(WriteRejectionCode.IdentityConflict, "Vision binding or dose epoch is already registered.");
    }
    return this.requestConflict(draft);
  }

  private requestConflict(draft: SimulationBusinessDraft): CommitRejection | null {
    if (isTitrationSegmentEffect(draft) || isTitrationRefill(draft)) {
      const { request, window_commit_id } = draft.payload;
      if (this.inflightTasks.size || this.refillLedger.hasRequest(request.request_id) || this.segmentLedger.hasRequest(request.request_id))
        return reject(WriteRejectionCode.IdentityConflict, "Task unit or request is already registered.");
      if (this.segmentLedger.reserveConflict(window_commit_id, draft.correlation.operation_id) || this.refillLedger.hasWindow(window_commit_id))
        return reject(WriteRejectionCode.IdentityConflict, "Vision window or operation has already been used.");
    }
    return null;
  }

  private preparePublication(snapshot: CommitSnapshot, check: (draft: SimulationBusinessDraft) => CommitRejection | null): PreparedBusinessCommit | CommitRejection | AlreadyCommitted {
    const verified = this.verifyChanges(snapshot, check);
    if (!("replacements" in verified)) return verified;
    const { draft } = snapshot;
    const { event_type, correlation, payload, commit_id, input_event_ids, settlement_keys, changes } = draft;
    return {
      status: BusinessCommitPreparationStatus.Ready, record_identity: snapshot.record_identity,
      record_draft: { event_type, correlation, payload: { ...payload, commit_id, input_event_ids, settlement_keys, changes } },
      publish: (receipt) => this.applyCommit(snapshot, receipt, verified.before, verified.replacements),
    };
  }

  replay(snapshot: CommitSnapshot, receipt: DurableReceipt): CommitRejection | null {
    const verified = this.verifyChanges(snapshot, draft => this.conflicts[draft.event_type](draft));
    if (!("replacements" in verified)) return verified.status === WriteStatus.AlreadyCommitted ? null : verified;
    this.applyCommit(snapshot, receipt, verified.before, verified.replacements);
    return null;
  }

  private verifyChanges(snapshot: CommitSnapshot, check: (draft: SimulationBusinessDraft) => CommitRejection | null) {
    const { draft } = snapshot;
    const conflict = this.lookupPriorCommit(snapshot) ?? this.settlementConflict(draft)
      ?? this.replacementConflict(draft) ?? this.dependencyConflict(draft)
      ?? this.versionConflict(draft) ?? check(draft);
    if (conflict) return conflict;
    const replacements = this.prepareReplacements(snapshot);
    if (!replacements) return reject(WriteRejectionCode.Validation, "Task replacement conflicts with its fixed definition.");
    const before = isNativeEffect(draft) && draft.payload.phase === EffectCommitPhase.Reserve ? this.effectBefore(draft) : null;
    return { before, replacements };
  }

  lookupTitrationRequest(commit_id: string, operation: RequestOperation, operation_id: string, input: object,
    binding?: VisionBinding): CommitRejection | AlreadyCommitted | null {
    const prior = this.commits.get(commit_id);
    if (!prior) return null;
    try {
      if (prior.request_hash && prior.request_hash === titrationRequestHash(operation, operation_id, input, binding))
        return { status: WriteStatus.AlreadyCommitted, commit_id, receipt: prior.receipt };
    } catch { return reject(WriteRejectionCode.Validation, "Invalid request for an existing commit ID."); }
    return reject(WriteRejectionCode.IdentityConflict, "Commit ID already belongs to another request or lacks its original basis.");
  }

  restoreRequestHashes(archive: readonly ArchivedRecord[]): void {
    for (const { record } of archive) {
      if (record.event_type !== JournalEventType.TitrationLifecycleCommitted || isCompact(record)) continue;
      const draft = storedBusinessDraft(record, JournalEventType.TitrationLifecycleCommitted);
      const prior = this.commits.get(draft.commit_id);
      if (!prior || prior.request_hash || prior.receipt.record_hash !== record.record_hash) continue;
      const request_hash = recordedRequestHash(draft);
      if (request_hash && snapshotVerifiedCommit(draft).content_hash === prior.content_hash)
        this.commits.set(draft.commit_id, { ...prior, request_hash });
    }
  }

  lookupPriorCommit({ draft, content_hash }: CommitSnapshot): CommitRejection | AlreadyCommitted | null {
    const prior = this.commits.get(draft.commit_id);
    if (!prior) return null;
    if (prior.content_hash !== content_hash) return reject(WriteRejectionCode.IdentityConflict, "Commit ID already has different content.");
    return { status: WriteStatus.AlreadyCommitted, commit_id: draft.commit_id, receipt: prior.receipt };
  }
  private settlementConflict(draft: SimulationBusinessDraft): CommitRejection | null {
    if (draft.settlement_keys.some((key) => this.retiredSettlements.has(key) || this.settlements.has(key) || this.startupLedger.has(key) || this.visionLedger.has(key) || this.segmentLedger.has(key) || this.refillLedger.has(key))) {
      return reject(WriteRejectionCode.IdentityConflict, "Settlement identity already committed.");
    }
    return null;
  }
  private replacementConflict(draft: SimulationBusinessDraft): CommitRejection | null {
    const keys = new Set<string>();
    const result = "action_result" in draft.payload ? draft.payload.action_result : null;
    for (const change of draft.changes) {
      const entity = change.replacement, key = entityKey(change);
      if ((change.entity_kind === EntityKind.Task && this.prunedTasks.has(change.entity_id)) || keys.has(key) || change.entity_id !== entity.entity_id) {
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
  private simulationLiquidConflict(draft: SimulationBusinessDraft): CommitRejection | null {
    if (draft.event_type !== JournalEventType.SimulationLiquidReset) return null;
    if (this.simulationLiquidGenerations.has(simulationLiquidGenerationKey(draft)) || !simulationLiquidResetMatches(this.entities, this.unfinishedTaskIds(), draft)) {
      return reject(WriteRejectionCode.IdentityConflict, "Simulation liquid reset does not match its current session and entities.");
    }
    return null;
  }
  private nativeEffectConflict(draft: SimulationBusinessDraft): CommitRejection | null {
    if (!isNativeEffect(draft)) return null;
    const task = this.entities.get(`task/${draft.correlation.task_id}`), device = this.entities.get(`device/${draft.changes[1].entity_id}`);
    const generation = draft.correlation.communication_generation;
    if (task?.entity_kind !== EntityKind.Task || device?.entity_kind !== EntityKind.Device
      || (generation !== undefined && generation !== device.value.communication_generation)
      || !nativeEffectMatches(draft, task, this.operationFacts(draft.correlation.operation_id), this.settlements, this.inflightTasks.size !== 0)) {
      return reject(WriteRejectionCode.IdentityConflict, "Device effect does not match its reservation or evidence.");
    }
    return null;
  }
  private startupLifecycleConflict(draft: SimulationBusinessDraft): CommitRejection | null {
    if (draft.event_type === JournalEventType.StartupLifecycleCommitted && !this.startupLedger.matches(this.entities, this.facts, draft)) {
      return reject(WriteRejectionCode.IdentityConflict, "Startup lifecycle does not match the current entities, original reservation and durable facts.");
    }
    return null;
  }
  private titrationLifecycleConflict(draft: SimulationBusinessDraft): CommitRejection | null {
    if (draft.event_type === JournalEventType.TitrationLifecycleCommitted && !titrationLifecycleMatches({ entities: this.entities, facts: this.facts, windows: this.visionLedger, segments: this.segmentLedger, refills: this.refillLedger, anchors: this.positionAnchors }, draft)) {
      return reject(WriteRejectionCode.IdentityConflict, "Titration lifecycle does not match the current task, device, inventory and fixed resources.");
    }
    return null;
  }
  private segmentConflict(draft: SimulationBusinessDraft): CommitRejection | null {
    if (isTitrationSegmentEffect(draft) && this.refillLedger.hasRequest(draft.payload.request.request_id))
      return reject(WriteRejectionCode.IdentityConflict, "Finite segment request is already registered for refill.");
    if (isTitrationSegmentEffect(draft) && !this.segmentLedger.matches({ entities: this.entities, facts: this.facts, windows: this.visionLedger }, draft))
      return reject(WriteRejectionCode.IdentityConflict, "Finite segment does not match its private window, reservation and durable facts.");
    return null;
  }
  private lifecycleConflict(draft: SimulationBusinessDraft): CommitRejection | null {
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
    return null;
  }
  private budgetRevisionMatches(draft: TitrationBudgetRevisionDraft): boolean {
    const { input, device_id, expected_device_version } = draft.payload;
    const task = this.tasks.get(input.task_id), device = this.devices.get(device_id);
    if (!task || !device || device.version !== expected_device_version) return false;
    if (!this.revisionBindingMatches(draft)) return false;
    try {
      const resume = draft.payload.resume;
      if (resume && !this.visionLedger.canRecordAtomicWindow(resume.ready.binding.binding_id, resume.dose_epoch)) return false;
      return matchesBudgetChanges(task, device, draft);
    } catch (error) {
      if (error instanceof TitrationSegmentError) return false;
      throw error;
    }
  }
  private revisionBindingMatches(draft: TitrationBudgetRevisionDraft) {
    const binding = this.visionLedger.readLatest(draft.payload.input.task_id)?.ready.binding;
    return binding?.device_id === draft.payload.device_id && binding.action_id === draft.correlation.action_id
      && binding.plan_revision === draft.payload.input.expected_plan_revision;
  }
  private effectConflict(draft: SimulationBusinessDraft): CommitRejection | null {
    if (isDeviceEffect(draft) && !effectMatches({ entities: this.entities, settlements: this.settlements, facts: this.operationFacts(draft.correlation.operation_id) }, draft)) {
      return reject(WriteRejectionCode.IdentityConflict, "Effect reservation or durable fact identities do not match.");
    }
    return this.nativeEffectConflict(draft) ?? this.segmentConflict(draft);
  }
  private readonly conflicts = {
    [JournalEventType.TaskAccepted]: () => null,
    [JournalEventType.FieldHandover]: draft => draft.event_type === JournalEventType.FieldHandover && (this.unfinishedTaskIds().length || !fieldHandoverMatches(this.peekDevice(draft.payload.device_id) ?? undefined, this.facts.get(draft.input_event_ids[0]), draft,
        id => this.operationFacts(id), this.calibrationEvidence.get(draft.payload.device_id))) ? reject(WriteRejectionCode.IdentityConflict, "Invalid field handover.") : null,
    [JournalEventType.FieldInitialized]: (draft: SimulationBusinessDraft) =>
      draft.event_type === JournalEventType.FieldInitialized && !this.initializationMatches(draft) ? reject(WriteRejectionCode.IdentityConflict, "Invalid field initialization evidence.") : null,
    [JournalEventType.SimulationInitialized]: (draft: SimulationBusinessDraft) =>
      draft.event_type === JournalEventType.SimulationInitialized && !this.initializationMatches(draft) ? reject(WriteRejectionCode.IdentityConflict, "Invalid initialization evidence.") : null,
    [JournalEventType.RecoveryCommitted]: (draft: SimulationBusinessDraft) =>
      draft.event_type === JournalEventType.RecoveryCommitted && !recoveryMatches(this.entities, draft) ? reject(WriteRejectionCode.IdentityConflict, "Recovery changes do not match the committed state.") : null,
    [JournalEventType.SimulationLiquidReset]: (draft: SimulationBusinessDraft) => this.simulationLiquidConflict(draft),
    [JournalEventType.EffectCommitted]: (draft: SimulationBusinessDraft) => this.effectConflict(draft),
    [JournalEventType.TaskControlCommitted]: (draft: SimulationBusinessDraft) => this.lifecycleConflict(draft),
    [JournalEventType.VisionContextCommitted]: (draft: SimulationBusinessDraft) => this.lifecycleConflict(draft),
    [JournalEventType.BudgetRevisionCommitted]: (draft: SimulationBusinessDraft) => this.lifecycleConflict(draft),
    [JournalEventType.TaskPositionRefreshed]: (draft: SimulationBusinessDraft) =>
      draft.event_type === JournalEventType.TaskPositionRefreshed && !positionQueryMatches({entities: this.entities, facts: this.operationFacts(draft.correlation.operation_id), anchors: this.positionAnchors}, draft)
        ? reject(WriteRejectionCode.IdentityConflict, "Position query does not match its evidence.") : null,
    [JournalEventType.DeviceStateCommitted]: (draft: SimulationBusinessDraft) =>
      draft.event_type === JournalEventType.DeviceStateCommitted && ((draft.payload.operation === DeviceStateOperation.ReconciliationConnect && !this.canConnectForReconciliation(draft.changes[0].entity_id))
        || (draft.payload.operation === DeviceStateOperation.Reconnect && this.hasUnsettledDeviceWork())
        || !deviceStateMatches(this.entities, this.operationFacts(draft.correlation.operation_id), draft))
        ? reject(WriteRejectionCode.IdentityConflict, "Device state does not match its evidence.") : null,
    [JournalEventType.StartupLifecycleCommitted]: (draft: SimulationBusinessDraft) => this.startupLifecycleConflict(draft),
    [JournalEventType.TitrationLifecycleCommitted]: (draft: SimulationBusinessDraft) => this.titrationLifecycleConflict(draft),
    [JournalEventType.ShakeLifecycleCommitted]: (draft: SimulationBusinessDraft) => draft.event_type === JournalEventType.ShakeLifecycleCommitted
      && !shakeCompletionMatches({ entities: this.entities, anchors: this.positionAnchors, settlements: this.settlements }, draft) ? reject(WriteRejectionCode.IdentityConflict, "Missing final return.") : null,
    [JournalEventType.WaterLifecycleCommitted]: () => null,
    [JournalEventType.AddLifecycleCommitted]: () => null,
    [JournalEventType.DropwiseLifecycleCommitted]: draft => {
      if (!isDropwiseDisposition(draft)) return null;
      return dropwiseDispositionMatches(this.peekTask(draft.correlation.task_id), this.peekDevice(draft.payload.device_id), this.facts, draft)
        ? null : reject(WriteRejectionCode.IdentityConflict, "滴加余液处置与任务、设备或现场证据不符。");
    },
  } satisfies Record<SimulationBusinessDraft["event_type"], (draft: SimulationBusinessDraft) => CommitRejection | null>;
  private dependencyConflict(draft: SimulationBusinessDraft): CommitRejection | null {
    const task = "task_id" in draft.correlation ? this.peekTask(draft.correlation.task_id) : null;
    if (task?.value.status === TaskStatus.Interrupted && draft.event_type !== JournalEventType.RecoveryCommitted)
      return reject(WriteRejectionCode.IdentityConflict, "Interrupted task requires reconciliation.");

    return this.readVersionConflict(draft) ?? this.dropwiseIntervalConflict(draft, task)
      ?? this.addTransferConflict(draft, task) ?? this.actionNodeConflict(draft, task) ?? this.positionAnchorConflict(draft, task);
  }
  private readVersionConflict(draft: SimulationBusinessDraft): CommitRejection | null {
    const payload = draft.payload;
    if ("expected_device_version" in payload && "device_id" in payload && this.entities.get(`device/${payload.device_id}`)?.version !== payload.expected_device_version)
      return reject(WriteRejectionCode.VersionConflict, "Device dependency changed.");
    return this.inventoryReadConflict(draft);
  }
  private inventoryReadConflict(draft: SimulationBusinessDraft): CommitRejection | null {
    const payload = draft.payload;
    if (!("expected_inventory_version" in payload && "inventory_id" in payload)) return null;
    if (this.entities.get(`inventory/${payload.inventory_id}`)?.version !== payload.expected_inventory_version)
      return reject(WriteRejectionCode.VersionConflict, "Inventory dependency changed.");
    if ("transfer_node_id" in payload && !taskReferencesInventory(draft, payload.inventory_id, payload.expected_inventory_version))
      return reject(WriteRejectionCode.VersionConflict, "Inventory reference differs from task progress.");
    return null;
  }
  private dropwiseIntervalConflict(draft: SimulationBusinessDraft, task: SimulationTaskEntity | null): CommitRejection | null {
    if (draft.event_type === JournalEventType.DropwiseLifecycleCommitted && draft.payload.operation === DropwiseLifecycleOperation.PrepareNextPortion) {
      const previous = task?.value.progress, next = draft.changes[0].replacement.value.progress;
      if (!previous || !next || !("deadline_at" in previous) || !("deadline_at" in next) || previous.deadline_at !== next.deadline_at)
        return reject(WriteRejectionCode.IdentityConflict, "Dropwise interval changed.");
    }
    return null;
  }
  private addTransferConflict(draft: SimulationBusinessDraft, task: SimulationTaskEntity | null): CommitRejection | null {
    if (draft.event_type === JournalEventType.AddLifecycleCommitted && draft.payload.operation === AddLifecycleOperation.FinishBatch) {
      const previous = task?.value.progress, next = draft.changes[0].replacement.value.progress;
      if (!previous || !next || !("transfer_progress" in previous) || !("clean_progress" in next)
        || previous.transfer_progress?.node_id !== draft.payload.transfer_node_id || (next.clean_progress?.node_id ?? null) !== draft.payload.clean_node_id)
        return reject(WriteRejectionCode.IdentityConflict, "Transfer or cleaning node changed.");
    }
    return null;
  }
  private actionNodeConflict(draft: SimulationBusinessDraft, task: SimulationTaskEntity | null): CommitRejection | null {
    const payload = draft.payload;
    if (task && "expected_device_version" in payload && "parent_node_id" in payload) {
      const replacement = draft.changes.find(change => change.entity_kind === EntityKind.Task)?.replacement;
      const progress = replacement?.entity_kind === EntityKind.Task ? replacement.value.progress : null;
      if (progress && "action_id" in draft.correlation && progress.action_id === draft.correlation.action_id && progress.node_id !== payload.parent_node_id)
        return reject(WriteRejectionCode.IdentityConflict, "Active action node changed.");
    }
    return null;
  }
  private positionAnchorConflict(draft: SimulationBusinessDraft, task: SimulationTaskEntity | null): CommitRejection | null {
    const payload = draft.payload;
    if ("position_commit_id" in payload && "position_operation_id" in payload && "task_id" in draft.correlation) {
      const anchor = this.positionAnchors.get(draft.correlation.task_id);
      if (!anchor || anchor.task.version !== task?.version || anchor.device.version !== this.devices.get(anchor.device.entity_id)?.version
        || anchor.commit_id !== payload.position_commit_id || anchor.operation_id !== payload.position_operation_id)
        return reject(WriteRejectionCode.IdentityConflict, "Position anchor changed.");
    }
    return null;
  }
  private versionConflict(draft: SimulationBusinessDraft): CommitRejection | null {
    const creation = draft.event_type === JournalEventType.TaskAccepted || draft.event_type === JournalEventType.SimulationInitialized || draft.event_type === JournalEventType.FieldInitialized;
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
  private effectBefore(draft: NativeEffect): EffectBefore | null {
    const task = this.tasks.get(draft.changes[0].entity_id), device = this.devices.get(draft.changes[1].entity_id);
    return task && device ? { task, device } : null;
  }
  private applyCommit({ draft, content_hash }: CommitSnapshot, receipt: DurableReceipt, before: EffectBefore | null,
    replacements: readonly SimulationBusinessEntity[]): void {
    const request_hash = recordedRequestHash(draft);
    this.commits.set(draft.commit_id, { content_hash, receipt, ...(request_hash && { request_hash }) });
    if (isNativeEffect(draft) || isDeviceEffect(draft)) {
      const settlement = isNativeEffect(draft) ? { draft, receipt, before } : { draft, receipt };
      for (const key of draft.settlement_keys) this.settlements.set(key, settlement);
    }
    const resumed = resumedPositionAnchor(draft, this.entities, this.positionAnchors);
    this.startupLedger.remember(this.entities, draft, receipt);
    this.publishVisionIndexes(draft, receipt);
    for (const entity of replacements) this.indexEntity(entity);
    const anchor = publishedPositionAnchor(draft, this.entities, receipt) ?? resumed;
    if (anchor) this.positionAnchors.set(anchor.task.entity_id, anchor);
    this.publishReconciliationBasis(draft, this.entities, receipt);
    if (draft.event_type === JournalEventType.SimulationLiquidReset) {
      this.simulationLiquidGenerations.add(simulationLiquidGenerationKey(draft));
    }
  }

  private publishVisionIndexes(draft: SimulationBusinessDraft, receipt: DurableReceipt): void {
    this.segmentLedger.remember(this.entities, this.visionLedger, draft, receipt);
    this.refillLedger.remember(draft, receipt);
    if (draft.event_type === JournalEventType.VisionContextCommitted) this.visionLedger.rememberWindow(draft, receipt);
    if (draft.event_type === JournalEventType.BudgetRevisionCommitted && isAtomicBudgetRevision(draft)) {
      this.visionLedger.rememberAtomicWindow(projectAtomicBudgetWindow(draft), draft.payload.resume.ready, receipt);
    }
    if (isFinalReviewStart(draft)) this.visionLedger.rememberFinalReview(draft, receipt);
    if (isTitrationEndpoint(draft)) this.visionLedger.rememberEndpoint(draft, receipt);
  }

  private publishReconciliationBasis(draft: SimulationBusinessDraft, entities: ReadonlyMap<string, SimulationBusinessEntity>, receipt: DurableReceipt): void {
    if (draft.event_type === JournalEventType.SimulationInitialized || draft.event_type === JournalEventType.FieldInitialized) this.reconciliation.initialize(draft.payload.snapshot);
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
      if (entity.value.mock !== draft.payload.mock || draft.payload.snapshot.hardware_verified === draft.payload.mock || !validEvidence(entity.value)) return false;
      if (entity.entity_kind === EntityKind.Device && !entity.value.mock &&
        entity.value.snapshot_hash !== (draft.payload.snapshot.calibration_base_hash ?? draft.payload.snapshot.content_hash)) return false;
      if (entity.entity_kind === EntityKind.Device) return true;
      return entity.value.knowledge !== StateCertainty.Known || (entity.value.basis === PhysicalBasis.OperatorDeclared
        && entity.value.evidence_ids.includes(declaration));
    });
  }

}
