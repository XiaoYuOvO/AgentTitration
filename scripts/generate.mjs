import { mkdir, open } from "node:fs/promises";
import { writeSchemaIndex } from "./write-schema-index.mjs";
import { ActionSchema, PlanSchema, SourceSchema } from "../dist/contracts/src/plan.js";
import { StartupInspectionCommitSchema, StartupInspectionRecordSchema, StartupArmReserveCommitSchema, StartupArmReserveRecordSchema, StartupArmSettleCommitSchema, StartupArmSettleRecordSchema, StartupLifecycleCommitSchema, StartupLifecycleRecordSchema } from "../dist/contracts/src/startup-lifecycle-commit.js";
import { TitrationInspectionCommitSchema, TitrationInspectionRecordSchema, TitrationIntakeCommitSchema, TitrationIntakeRecordSchema, TitrationTargetCommitSchema, TitrationTargetRecordSchema, TitrationRefillCommitSchema, TitrationRefillRecordSchema, TitrationFinalReviewStartCommitSchema, TitrationFinalReviewStartRecordSchema, TitrationFinalReviewResolutionCommitSchema, TitrationFinalReviewResolutionRecordSchema, TitrationResidueCommitSchema, TitrationResidueRecordSchema, TitrationCompletionCommitSchema, TitrationCompletionRecordSchema, TitrationLifecycleCommitSchema, TitrationLifecycleRecordSchema } from "../dist/contracts/src/titration-lifecycle-commit.js";
import { TitrationRefillWriteSchema } from "../dist/contracts/src/titration-refill.js";
import { ActionProgressSchema } from "../dist/contracts/src/action-progress.js";
import { ExecutionUnitSchema } from "../dist/contracts/src/execution-unit.js";
import { TaskPauseSchema, TaskStatusSchema } from "../dist/contracts/src/task-state.js";
import { ActionResultSchema, NonVisualDecisionSchema } from "../dist/contracts/src/action-decision.js";
import { SimulationTaskEntitySchema, SimulationTaskSchema } from "../dist/contracts/src/simulation-task.js";
import { SimulationInventoryEntitySchema, SimulationInventorySchema } from "../dist/contracts/src/inventory.js";
import { LiquidPathSchema } from "../dist/contracts/src/liquid-path.js";
import { SimulationDeviceSchema, SimulationDeviceEntitySchema } from "../dist/contracts/src/simulation-device.js";
import { LayoutGeometrySchema, LayoutSchema } from "../dist/contracts/src/layout.js";
import { SourceContainerSchema } from "../dist/contracts/src/sources.js";
import { NativeCommandSchema, SyncCommandSchema } from "../dist/contracts/src/device.js";
import { ApiErrorSchema, JsonValueSchema, CredentialsSchema, DiscoverySchema, PrincipalSchema } from "../dist/contracts/src/runtime.js";
import { TaskSubmitInputSchema, TaskGetInputSchema, RequestGetInputSchema, TaskAcceptedViewSchema, TaskViewSchema, RequestRecordSchema, ServiceSnapshotSchema } from "../dist/contracts/src/service-requests.js";
import { DeviceListResponseSchema, LayoutResponseSchema, VisionModelResponseSchema, VisionModelListResponseSchema, VisionProjectResponseSchema, VisionProjectPreviewResponseSchema, TaskSubmitHttpSchema, ServiceResponseSchema, PlanPreviewResponseSchema, TaskResponseSchema, TaskLogsResponseSchema, RequestResponseSchema, TaskSubmitResponseSchema } from "../dist/contracts/src/service-http.js";
import { LayoutGetInputSchema } from "../dist/contracts/src/layout-query.js";
import { ReconciliationGetInputSchema, ReconciliationListInputSchema } from "../dist/contracts/src/reconciliation-query.js";
import { ReconciliationSubmitHttpSchema, ReconciliationSubmittedSchema, ReconciliationSubmitRecordSchema } from "../dist/contracts/src/reconciliation-submit.js";
import { ReconciliationListResponseSchema, ReconciliationResponseSchema } from "../dist/contracts/src/service-http.js";
import { SegmentPublishedRecordSchema } from "../dist/contracts/src/segment-publication.js";
import { VisionModelGetInputSchema, VisionModelListInputSchema } from "../dist/contracts/src/vision-model-query.js";
import { VisionProjectCreateHttpSchema, VisionProjectCreateRecordSchema } from "../dist/contracts/src/vision-project-create.js";
import { WaitTaskControlHttpSchema, WaitTaskControlViewSchema } from "../dist/contracts/src/wait-task-control.js";
import { CalibrationSchema, SimulationProfileSchema } from "../dist/contracts/src/simulation.js";
import { SimulationSnapshotSchema } from "../dist/contracts/src/simulation-snapshot.js";
import { PlanLimitsSchema, SnapshotValidationIssueSchema, SnapshotValidationIssuesSchema } from "../dist/contracts/src/snapshot-validation.js";
import { PlanIssueSchema, PlanAnalysisSchema, PlanAnalysisResultSchema, TaskAcceptanceContextSchema } from "../dist/contracts/src/plan-analysis.js";
import { RegisteredRecordSchema, SendIntentRecordSchema } from "../dist/contracts/src/journal-schema.js";
import { TailIsolationEvidenceSchema, TailIsolationPayloadSchema, TailIsolationRecordSchema } from "../dist/contracts/src/tail-isolation.js";
import { M1DeviceObservationSchema, M1DeviceObservationRecordSchema, M1FactDraftSchema } from "../dist/contracts/src/device-observation.js";
import { RecoveryCommitSchema, RecoveryRecordSchema, SimulationBusinessEntitySchema, SimulationEntityChangeSchema, SimulationBusinessCommitSchema, SimulationBusinessRecordSchema, SimulationPositionEffectDraftSchema, SimulationPositionEffectRecordSchema, SimulationPositionAdvanceDraftSchema, SimulationPositionAdvanceRecordSchema, SimulationValveEffectDraftSchema, SimulationValveEffectRecordSchema, SimulationPumpEffectDraftSchema, SimulationPumpEffectRecordSchema, SimulationIntakePumpDraftSchema, SimulationIntakePumpRecordSchema, SimulationCleanWaitDraftSchema, SimulationCleanWaitRecordSchema, SimulationCleanParallelDraftSchema, SimulationCleanParallelRecordSchema, SimulationCleanCycleDraftSchema, SimulationCleanCycleRecordSchema, SimulationCleanCompletionDraftSchema, SimulationCleanCompletionRecordSchema, SimulationTitrationSegmentReserveDraftSchema, SimulationTitrationSegmentSettleDraftSchema, SimulationTitrationSegmentDraftSchema, SimulationTitrationSegmentRecordSchema } from "../dist/contracts/src/simulation-commit.js";
import { TaskBusinessCommitSchema, TaskBusinessRecordSchema, TaskEntityChangeSchema, LocalTaskPayloadSchema, TaskAcceptedPayloadSchema } from "../dist/contracts/src/task-commit.js";
import { TaskPositionRefreshDraftSchema, TaskPositionRefreshRecordSchema } from "../dist/contracts/src/task-position-refresh.js";
import { DeviceStateCommitSchema, DeviceStateRecordSchema } from "../dist/contracts/src/device-state-commit.js";
import { SimulationLiquidResetDraftSchema, SimulationLiquidResetRecordSchema } from "../dist/contracts/src/simulation-liquid-reset.js";
import { WaterBatchCommitSchema, WaterIntakeCommitSchema, WaterCompletionCommitSchema, WaterBatchRecordSchema, WaterIntakeRecordSchema, WaterCompletionRecordSchema, WaterLifecycleCommitSchema, WaterLifecycleRecordSchema } from "../dist/contracts/src/water-lifecycle-commit.js";
import { ShakeCompletionCommitSchema, ShakeCompletionRecordSchema } from "../dist/contracts/src/shake-completion-commit.js";
import { createValidator } from "../dist/contracts/src/validation.js";
import { DropwiseInspectionCommitSchema, DropwiseInspectionRecordSchema, DropwiseIntakeCommitSchema, DropwiseIntakeRecordSchema, DropwiseTargetCommitSchema, DropwiseTargetRecordSchema, DropwiseBatchFinishCommitSchema, DropwiseBatchFinishRecordSchema, DropwiseNextPortionCommitSchema, DropwiseNextPortionRecordSchema, DropwisePostCleanCycleCommitSchema, DropwisePostCleanCycleRecordSchema, DropwiseCompletionCommitSchema, DropwiseCompletionRecordSchema, DropwiseLifecycleCommitSchema, DropwiseLifecycleRecordSchema } from "../dist/contracts/src/dropwise-lifecycle-commit.js";
import { TaskLogEntrySchema, TaskLogsGetInputSchema, TaskLogsPageSchema } from "../dist/contracts/src/task-log.js";
import { AddInspectionCommitSchema, AddInspectionRecordSchema, AddIntakeCommitSchema, AddIntakeRecordSchema, AddTargetCommitSchema, AddTargetRecordSchema, AddBatchFinishCommitSchema, AddBatchFinishRecordSchema, AddLifecycleCommitSchema, AddLifecycleRecordSchema, AddCompletionCommitSchema, AddCompletionRecordSchema, AddPreCleanCycleCommitSchema, AddPreCleanCycleRecordSchema } from "../dist/contracts/src/add-lifecycle-commit.js";
import { VisionRecorderSchema, VisionRecordingSchema, VisionProjectGetInputSchema, VisionProjectInputSchema, VisionProjectContentSchema, VisionProjectSnapshotSchema, VisionModelSnapshotSchema } from "../dist/contracts/src/vision-project.js";
import { TitrationSegmentRequestSchema, TitrationSegmentIdentitySchema, TitrationSegmentWriteSchema } from "../dist/contracts/src/titration-segment.js";
import { VisionWindowIdentitySchema, InitialVisionWindowCommitSchema, InitialVisionWindowRecordSchema, NextVisionWindowCommitSchema, NextVisionWindowRecordSchema, RefillVisionWindowCommitSchema, RefillVisionWindowRecordSchema, VisionWindowCommitSchema, VisionWindowRecordSchema } from "../dist/contracts/src/vision-window-commit.js";
import { ResumeVisionWindowCommitSchema, ResumeVisionWindowIdentitySchema, ResumeVisionWindowRecordSchema, TitrationResumeInputSchema } from "../dist/contracts/src/vision-window-commit.js";
import { VisionReadyObservationDraftSchema, VisionReadyObservationRecordSchema } from "../dist/contracts/src/vision-ready-observation.js";
import { VisionBindingSchema, VisionReadySchema } from "../dist/contracts/src/vision-session.js";
import { BatchConcentrationSnapshotSchema, TaskAcceptanceResourcesSchema } from "../dist/contracts/src/task-acceptance-resources.js";

import { ServiceConfigSchema } from "../dist/contracts/src/service-config.js";
import { SourceCatalogSchema, InitialInventoryViewSchema, RuntimeInitializationResultSchema } from "../dist/contracts/src/runtime-initialization.js";

import { RuntimeServiceResultSchema } from "../dist/contracts/src/runtime-service.js";

import { TitrationBudgetRevisionInputSchema, TitrationBudgetRevisionCommitSchema, TitrationBudgetRevisionRecordSchema } from "../dist/contracts/src/titration-budget-revision.js";

import { TaskResumeHttpSchema, TitrationBudgetManagementHttpSchema, TitrationBudgetManagementInputSchema } from "../dist/contracts/src/titration-management.js";

const schemas = {
  TaskResumeHttp: TaskResumeHttpSchema,
  TitrationBudgetManagementHttp: TitrationBudgetManagementHttpSchema,
  TitrationBudgetManagementInput: TitrationBudgetManagementInputSchema,
  TitrationBudgetRevisionInput: TitrationBudgetRevisionInputSchema,
  TitrationBudgetRevisionCommit: TitrationBudgetRevisionCommitSchema,
  TitrationBudgetRevisionRecord: TitrationBudgetRevisionRecordSchema,
  TitrationRefillWrite: TitrationRefillWriteSchema,
  TitrationRefillCommit: TitrationRefillCommitSchema,
  TitrationRefillRecord: TitrationRefillRecordSchema,
  TitrationFinalReviewStartCommit: TitrationFinalReviewStartCommitSchema,
  TitrationFinalReviewStartRecord: TitrationFinalReviewStartRecordSchema,
  TitrationFinalReviewResolutionCommit: TitrationFinalReviewResolutionCommitSchema,
  TitrationFinalReviewResolutionRecord: TitrationFinalReviewResolutionRecordSchema,
  TitrationResidueCommit: TitrationResidueCommitSchema,
  TitrationResidueRecord: TitrationResidueRecordSchema,
  TitrationCompletionCommit: TitrationCompletionCommitSchema,
  TitrationCompletionRecord: TitrationCompletionRecordSchema,
  TitrationSegmentRequest: TitrationSegmentRequestSchema,
  TitrationSegmentIdentity: TitrationSegmentIdentitySchema,
  TitrationSegmentWrite: TitrationSegmentWriteSchema,
  SimulationTitrationSegmentReserveDraft: SimulationTitrationSegmentReserveDraftSchema,
  SimulationTitrationSegmentSettleDraft: SimulationTitrationSegmentSettleDraftSchema,
  SimulationTitrationSegmentDraft: SimulationTitrationSegmentDraftSchema,
  SimulationTitrationSegmentRecord: SimulationTitrationSegmentRecordSchema,
  VisionWindowIdentity: VisionWindowIdentitySchema,
  InitialVisionWindowCommit: InitialVisionWindowCommitSchema,
  InitialVisionWindowRecord: InitialVisionWindowRecordSchema,
  NextVisionWindowCommit: NextVisionWindowCommitSchema,
  NextVisionWindowRecord: NextVisionWindowRecordSchema,
  RefillVisionWindowCommit: RefillVisionWindowCommitSchema,
  RefillVisionWindowRecord: RefillVisionWindowRecordSchema,
  TitrationResumeInput: TitrationResumeInputSchema,
  ResumeVisionWindowIdentity: ResumeVisionWindowIdentitySchema,
  ResumeVisionWindowCommit: ResumeVisionWindowCommitSchema,
  ResumeVisionWindowRecord: ResumeVisionWindowRecordSchema,
  VisionWindowCommit: VisionWindowCommitSchema,
  VisionWindowRecord: VisionWindowRecordSchema,
  VisionReadyObservationDraft: VisionReadyObservationDraftSchema,
  VisionReadyObservationRecord: VisionReadyObservationRecordSchema,
  VisionBinding: VisionBindingSchema,
  VisionReady: VisionReadySchema,
  TitrationTargetCommit: TitrationTargetCommitSchema,
  TitrationTargetRecord: TitrationTargetRecordSchema,
  TitrationIntakeCommit: TitrationIntakeCommitSchema,
  TitrationIntakeRecord: TitrationIntakeRecordSchema,
  TitrationInspectionCommit: TitrationInspectionCommitSchema,
  TitrationInspectionRecord: TitrationInspectionRecordSchema,
  TitrationLifecycleCommit: TitrationLifecycleCommitSchema,
  TitrationLifecycleRecord: TitrationLifecycleRecordSchema,
  DropwisePostCleanCycleCommit: DropwisePostCleanCycleCommitSchema,
  DropwisePostCleanCycleRecord: DropwisePostCleanCycleRecordSchema,
  DropwiseCompletionCommit: DropwiseCompletionCommitSchema,
  DropwiseCompletionRecord: DropwiseCompletionRecordSchema,
  DropwiseNextPortionCommit: DropwiseNextPortionCommitSchema,
  DropwiseNextPortionRecord: DropwiseNextPortionRecordSchema,
  DropwiseBatchFinishCommit: DropwiseBatchFinishCommitSchema,
  DropwiseBatchFinishRecord: DropwiseBatchFinishRecordSchema,
  DropwiseTargetCommit: DropwiseTargetCommitSchema,
  DropwiseTargetRecord: DropwiseTargetRecordSchema,
  DropwiseIntakeCommit: DropwiseIntakeCommitSchema,
  DropwiseIntakeRecord: DropwiseIntakeRecordSchema,
  DropwiseLifecycleCommit: DropwiseLifecycleCommitSchema,
  DropwiseLifecycleRecord: DropwiseLifecycleRecordSchema,
  DropwiseInspectionCommit: DropwiseInspectionCommitSchema,
  DropwiseInspectionRecord: DropwiseInspectionRecordSchema,
  ShakeCompletionCommit: ShakeCompletionCommitSchema,
  ShakeCompletionRecord: ShakeCompletionRecordSchema,
  TaskLogEntry: TaskLogEntrySchema,
  TaskLogsGetInput: TaskLogsGetInputSchema,
  TaskLogsPage: TaskLogsPageSchema,
  TaskLogsResponse: TaskLogsResponseSchema,
  AddPreCleanCycleCommit: AddPreCleanCycleCommitSchema,
  AddPreCleanCycleRecord: AddPreCleanCycleRecordSchema,
  AddInspectionCommit: AddInspectionCommitSchema,
  AddInspectionRecord: AddInspectionRecordSchema,
  AddCompletionCommit: AddCompletionCommitSchema,
  AddCompletionRecord: AddCompletionRecordSchema,
  AddBatchFinishCommit: AddBatchFinishCommitSchema,
  AddBatchFinishRecord: AddBatchFinishRecordSchema,
  AddTargetCommit: AddTargetCommitSchema,
  AddTargetRecord: AddTargetRecordSchema,
  StartupInspectionCommit: StartupInspectionCommitSchema,
  StartupInspectionRecord: StartupInspectionRecordSchema,
  StartupArmReserveCommit: StartupArmReserveCommitSchema,
  StartupArmReserveRecord: StartupArmReserveRecordSchema,
  StartupArmSettleCommit: StartupArmSettleCommitSchema,
  StartupArmSettleRecord: StartupArmSettleRecordSchema,
  StartupLifecycleCommit: StartupLifecycleCommitSchema,
  StartupLifecycleRecord: StartupLifecycleRecordSchema,
  AddLifecycleCommit: AddLifecycleCommitSchema,
  AddLifecycleRecord: AddLifecycleRecordSchema,
  AddIntakeCommit: AddIntakeCommitSchema,
  AddIntakeRecord: AddIntakeRecordSchema,
  SimulationCleanParallelDraft: SimulationCleanParallelDraftSchema,
  SimulationCleanParallelRecord: SimulationCleanParallelRecordSchema,
  SimulationCleanCompletionDraft: SimulationCleanCompletionDraftSchema,
  SimulationCleanCompletionRecord: SimulationCleanCompletionRecordSchema,
  SimulationCleanCycleDraft: SimulationCleanCycleDraftSchema,
  SimulationCleanCycleRecord: SimulationCleanCycleRecordSchema,
  SimulationCleanWaitDraft: SimulationCleanWaitDraftSchema,
  SimulationCleanWaitRecord: SimulationCleanWaitRecordSchema,
  SimulationLiquidResetDraft: SimulationLiquidResetDraftSchema,
  SimulationLiquidResetRecord: SimulationLiquidResetRecordSchema,
  WaterIntakeCommit: WaterIntakeCommitSchema,
  WaterIntakeRecord: WaterIntakeRecordSchema,
  WaterBatchCommit: WaterBatchCommitSchema,
  WaterCompletionCommit: WaterCompletionCommitSchema,
  WaterBatchRecord: WaterBatchRecordSchema,
  WaterCompletionRecord: WaterCompletionRecordSchema,
  WaterLifecycleCommit: WaterLifecycleCommitSchema,
  WaterLifecycleRecord: WaterLifecycleRecordSchema,
  SimulationIntakePumpDraft: SimulationIntakePumpDraftSchema,
  SimulationIntakePumpRecord: SimulationIntakePumpRecordSchema,
  SimulationPumpEffectDraft: SimulationPumpEffectDraftSchema,
  SimulationPumpEffectRecord: SimulationPumpEffectRecordSchema,
  SimulationValveEffectDraft: SimulationValveEffectDraftSchema,
  SimulationValveEffectRecord: SimulationValveEffectRecordSchema,
  SimulationPositionAdvanceDraft: SimulationPositionAdvanceDraftSchema,
  SimulationPositionAdvanceRecord: SimulationPositionAdvanceRecordSchema,
  TaskPositionRefreshDraft: TaskPositionRefreshDraftSchema,
  TaskPositionRefreshRecord: TaskPositionRefreshRecordSchema,
  SimulationPositionEffectDraft: SimulationPositionEffectDraftSchema,
  SimulationPositionEffectRecord: SimulationPositionEffectRecordSchema,
  DeviceStateCommit: DeviceStateCommitSchema,
  DeviceStateRecord: DeviceStateRecordSchema,
  RuntimeServiceResult: RuntimeServiceResultSchema,
  ServiceConfig: ServiceConfigSchema,
  SourceCatalog: SourceCatalogSchema,
  InitialInventoryView: InitialInventoryViewSchema,
  RuntimeInitializationResult: RuntimeInitializationResultSchema,
  Action: ActionSchema,
  ActionProgress: ActionProgressSchema,
  ExecutionUnit: ExecutionUnitSchema,
  TaskStatus: TaskStatusSchema,
  TaskPause: TaskPauseSchema,
  ActionResult: ActionResultSchema,
  NonVisualDecision: NonVisualDecisionSchema,
  SimulationTask: SimulationTaskSchema,
  SimulationTaskEntity: SimulationTaskEntitySchema,
  SimulationInventory: SimulationInventorySchema,
  SimulationInventoryEntity: SimulationInventoryEntitySchema,
  LiquidPath: LiquidPathSchema,
  SimulationDevice: SimulationDeviceSchema,
  SimulationDeviceEntity: SimulationDeviceEntitySchema,
  Plan: PlanSchema,
  Source: SourceSchema,
  LayoutGeometry: LayoutGeometrySchema,
  Layout: LayoutSchema,
  SourceContainer: SourceContainerSchema,
  NativeCommand: NativeCommandSchema,
  SyncCommand: SyncCommandSchema,
  Credentials: CredentialsSchema,
  Discovery: DiscoverySchema,
  Principal: PrincipalSchema,
  JsonValue: JsonValueSchema,
  ApiError: ApiErrorSchema,
  TaskSubmitInput: TaskSubmitInputSchema,
  TaskGetInput: TaskGetInputSchema,
  RequestGetInput: RequestGetInputSchema,
  TaskAcceptedView: TaskAcceptedViewSchema,
  TaskView: TaskViewSchema,
  RequestRecord: RequestRecordSchema,
  ServiceSnapshot: ServiceSnapshotSchema,
  TaskSubmitHttp: TaskSubmitHttpSchema,
  WaitTaskControlHttp: WaitTaskControlHttpSchema,
  WaitTaskControlView: WaitTaskControlViewSchema,
  ServiceResponse: ServiceResponseSchema,
  SegmentPublishedRecord: SegmentPublishedRecordSchema,
  DeviceListResponse: DeviceListResponseSchema,
  LayoutResponse: LayoutResponseSchema,
  LayoutGetInput: LayoutGetInputSchema,
  ReconciliationGetInput: ReconciliationGetInputSchema,
  ReconciliationListInput: ReconciliationListInputSchema,
  ReconciliationResponse: ReconciliationResponseSchema,
  ReconciliationListResponse: ReconciliationListResponseSchema,
  ReconciliationSubmitHttp: ReconciliationSubmitHttpSchema,
  ReconciliationSubmitted: ReconciliationSubmittedSchema,
  ReconciliationSubmitRecord: ReconciliationSubmitRecordSchema,
  PlanPreviewResponse: PlanPreviewResponseSchema,
  TaskResponse: TaskResponseSchema,
  RequestResponse: RequestResponseSchema,
  TaskSubmitResponse: TaskSubmitResponseSchema,
  Calibration: CalibrationSchema,
  SimulationProfile: SimulationProfileSchema,
  SimulationSnapshot: SimulationSnapshotSchema,
  PlanLimits: PlanLimitsSchema,
  PlanIssue: PlanIssueSchema,
  PlanAnalysis: PlanAnalysisSchema,
  PlanAnalysisResult: PlanAnalysisResultSchema,
  TaskAcceptanceContext: TaskAcceptanceContextSchema,
  SnapshotValidationIssue: SnapshotValidationIssueSchema,
  SnapshotValidationIssues: SnapshotValidationIssuesSchema,
  RegisteredRecord: RegisteredRecordSchema,
  SendIntentRecord: SendIntentRecordSchema,
  M1DeviceObservation: M1DeviceObservationSchema,
  M1DeviceObservationRecord: M1DeviceObservationRecordSchema,
  M1FactDraft: M1FactDraftSchema,
  SimulationBusinessEntity: SimulationBusinessEntitySchema,
  SimulationEntityChange: SimulationEntityChangeSchema,
  SimulationBusinessCommit: SimulationBusinessCommitSchema,
  SimulationBusinessRecord: SimulationBusinessRecordSchema,
  RecoveryCommit: RecoveryCommitSchema,
  RecoveryRecord: RecoveryRecordSchema,
  TailIsolationEvidence: TailIsolationEvidenceSchema,
  TailIsolationPayload: TailIsolationPayloadSchema,
  TailIsolationRecord: TailIsolationRecordSchema,
  TaskBusinessCommit: TaskBusinessCommitSchema,
  TaskBusinessRecord: TaskBusinessRecordSchema,
  TaskEntityChange: TaskEntityChangeSchema,
  LocalTaskPayload: LocalTaskPayloadSchema,
  TaskAcceptedPayload: TaskAcceptedPayloadSchema,
  VisionRecorder: VisionRecorderSchema,
  VisionRecording: VisionRecordingSchema,
  VisionProjectInput: VisionProjectInputSchema,
  VisionProjectGetInput: VisionProjectGetInputSchema,
  VisionProjectResponse: VisionProjectResponseSchema,
  VisionModelGetInput: VisionModelGetInputSchema,
  VisionModelListInput: VisionModelListInputSchema,
  VisionModelResponse: VisionModelResponseSchema,
  VisionModelListResponse: VisionModelListResponseSchema,
  VisionProjectPreviewResponse: VisionProjectPreviewResponseSchema,
  VisionProjectCreateHttp: VisionProjectCreateHttpSchema,
  VisionProjectCreateRecord: VisionProjectCreateRecordSchema,
  VisionProjectContent: VisionProjectContentSchema,
  VisionProjectSnapshot: VisionProjectSnapshotSchema,
  VisionModelSnapshot: VisionModelSnapshotSchema,
  BatchConcentrationSnapshot: BatchConcentrationSnapshotSchema,
  TaskAcceptanceResources: TaskAcceptanceResourcesSchema,
};
for (const schema of Object.values(schemas)) createValidator(schema);
await mkdir(new URL("../dist/contracts/", import.meta.url), { recursive: true });
const schemaFile = await open(new URL("../dist/contracts/schemas.json", import.meta.url), "w");
try { await writeSchemaIndex(schemaFile, schemas); } finally { await schemaFile.close(); }
console.log(`Generated ${Object.keys(schemas).length} validated contract schemas.`);
