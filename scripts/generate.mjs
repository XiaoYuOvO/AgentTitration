import { mkdir, open } from "node:fs/promises";
import { writeSchemaIndex } from "./write-schema-index.mjs";
import { ActionSchema, PlanSchema, SourceSchema } from "../dist/contracts/src/plan.js";
import { StartupInspectionDraftSchema, StartupInspectionRecordSchema, StartupPreparationReserveDraftSchema, StartupPreparationReserveRecordSchema, StartupPreparationSettleDraftSchema, StartupPreparationSettleRecordSchema, StartupArmReserveDraftSchema, StartupArmReserveRecordSchema, StartupArmSettleDraftSchema, StartupArmSettleRecordSchema, StartupLifecycleDraftSchema, StartupLifecycleRecordSchema } from "../dist/contracts/src/startup-lifecycle-commit.js";
import { TitrationInspectionDraftSchema, TitrationInspectionRecordSchema, TitrationIntakeDraftSchema, TitrationIntakeRecordSchema, TitrationTargetDraftSchema, TitrationTargetRecordSchema, TitrationRefillDraftSchema, TitrationRefillRecordSchema, TitrationFinalReviewStartDraftSchema, TitrationFinalReviewStartRecordSchema, TitrationFinalReviewResolutionDraftSchema, TitrationFinalReviewResolutionRecordSchema, TitrationResidueDraftSchema, TitrationResidueRecordSchema, TitrationDispositionDraftSchema, TitrationDispositionRecordSchema, TitrationCleanCycleDraftSchema, TitrationCleanCycleRecordSchema, TitrationCompletionDraftSchema, TitrationCompletionRecordSchema, TitrationVisionControlDraftSchema, TitrationVisionControlRecordSchema, TitrationLifecycleDraftSchema, TitrationLifecycleRecordSchema } from "../dist/contracts/src/titration-lifecycle-commit.js";
import { ActionProgressSchema } from "../dist/contracts/src/action-progress.js";
import { ExecutionUnitSchema } from "../dist/contracts/src/execution-unit.js";
import { TaskPauseSchema, TaskStatusSchema } from "../dist/contracts/src/task-state.js";
import { ActionResultSchema } from "../dist/contracts/src/action-decision.js";
import { SimulationTaskEntitySchema, SimulationTaskSchema } from "../dist/contracts/src/simulation-task.js";
import { SimulationInventoryEntitySchema, SimulationInventorySchema } from "../dist/contracts/src/inventory.js";
import { LiquidPathSchema } from "../dist/contracts/src/liquid-path.js";
import { SimulationDeviceSchema, SimulationDeviceEntitySchema } from "../dist/contracts/src/simulation-device.js";
import { LayoutGeometrySchema, LayoutSchema } from "../dist/contracts/src/layout.js";
import { SourceContainerSchema } from "../dist/contracts/src/sources.js";
import { labDataSchemas, LabDataSchemaQuerySchema } from "../dist/contracts/src/lab-data.js";
import { LabDataSchemaResponseSchema } from "../dist/contracts/src/service-http.js";
import { NativeCommandSchema, SyncCommandSchema } from "../dist/contracts/src/device.js";
import { ApiErrorSchema, JsonValueSchema, CredentialsSchema, DiscoverySchema, PrincipalSchema } from "../dist/contracts/src/runtime.js";
import { TaskSubmitInputSchema, TaskGetInputSchema, RequestGetInputSchema, TaskAcceptedViewSchema, TaskQueryViewSchema, PrunedTaskViewSchema, RequestRecordSchema, ServiceSnapshotSchema } from "../dist/contracts/src/service-requests.js";
import { ConfigResponseSchema, DeviceListResponseSchema, LayoutResponseSchema, VisionModelResponseSchema, VisionModelListResponseSchema, VisionCapabilitiesResponseSchema, VisionProjectListResponseSchema, VisionProjectResponseSchema, VisionProjectPreviewResponseSchema, TaskSubmitHttpSchema, ServiceResponseSchema, PlanPreviewResponseSchema, TaskResponseSchema, TaskLogsResponseSchema, RequestResponseSchema, ApiWriteResponseSchema } from "../dist/contracts/src/service-http.js";
import { LabImportFileSchema, LabImportLimitsSchema, LabImportHttpSchema, LabImportReceiptSchema, LabImportInputSchema, LabImportPreviewSchema } from "../dist/contracts/src/lab-data-import.js";
import { LabExportDocumentSchema, LabExportHttpSchema, LabExportRecordSchema, LabExportReceiptSchema } from "../dist/contracts/src/lab-data-export.js";
import { LabChangesHttpSchema, LabPartRecordSchema, LabSealRecordSchema, LabCommitRecordSchema } from "../dist/contracts/src/lab-data-commit.js";
import { LabChangesInputSchema, LabChangesPreviewSchema } from "../dist/contracts/src/lab-data-changes.js";
import { LabChangesPreviewResponseSchema } from "../dist/contracts/src/service-http.js";
import { CatalogQuerySchema, CatalogPageSchema, LabDataReadSchema } from "../dist/contracts/src/lab-catalog-query.js";
import { CatalogResponseSchema } from "../dist/contracts/src/service-http.js";
import { LayoutGetInputSchema } from "../dist/contracts/src/layout-query.js";
import { ReconciliationGetInputSchema, ReconciliationListInputSchema } from "../dist/contracts/src/reconciliation-query.js";
import { ReconciliationSubmitHttpSchema, ReconciliationSubmittedSchema, ReconciliationSubmitRecordSchema } from "../dist/contracts/src/reconciliation-submit.js";
import { ReconciliationListResponseSchema, ReconciliationResponseSchema } from "../dist/contracts/src/service-http.js";
import { SegmentPublishedRecordSchema } from "../dist/contracts/src/segment-publication.js";
import { VisionProjectListInputSchema } from "../dist/contracts/src/vision-project-query.js";
import { VisionModelGetInputSchema, VisionModelListInputSchema } from "../dist/contracts/src/vision-model-query.js";
import { ConfigReloadHttpSchema, ConfigReloadReceiptSchema } from "../dist/contracts/src/service-config.js";
import { CredentialReceiptSchema, CredentialUpdateHttpSchema } from "../dist/contracts/src/credential-update.js";
import { VisionProjectVersionHttpSchema, VisionProjectCommitRecordSchema, VisionProjectCreateHttpSchema, VisionProjectCreateRecordSchema } from "../dist/contracts/src/vision-project-create.js";
import { TaskControlHttpSchema, TaskControlViewSchema } from "../dist/contracts/src/task-control.js";
import { CalibrationSchema, SimulationProfileSchema } from "../dist/contracts/src/simulation.js";
import { SimulationSnapshotSchema } from "../dist/contracts/src/simulation-snapshot.js";
import { FieldManifestSchema } from "../dist/contracts/src/field-manifest.js";
import { FieldHandoverSchema, FieldHandoverDraftSchema, FieldHandoverRecordSchema } from "../dist/contracts/src/field-handover.js";
import { FieldInitializationDraftSchema, FieldInitializationRecordSchema } from "../dist/contracts/src/simulation-commit.js";
import { PlanLimitsSchema, SnapshotValidationIssueSchema, SnapshotValidationIssuesSchema } from "../dist/contracts/src/snapshot-validation.js";
import { PlanIssueSchema, PlanAnalysisSchema, PlanAnalysisResultSchema } from "../dist/contracts/src/plan-analysis.js";
import { CompactBusinessRecordSchema } from "../dist/contracts/src/journal-entity-delta.js";
import { HeartbeatWindowRecordSchema, HeartbeatFailureRecordSchema } from "../dist/contracts/src/heartbeat-journal.js";
import { RegisteredRecordSchema, SendIntentRecordSchema } from "../dist/contracts/src/journal-schema.js";
import { TailQuarantineEvidenceSchema, TailQuarantinePayloadSchema, TailQuarantineRecordSchema } from "../dist/contracts/src/tail-quarantine.js";
import { DeviceObservationSchema, DeviceObservationRecordSchema, FactDraftSchema } from "../dist/contracts/src/device-observation.js";
import { RecoveryDraftSchema, RecoveryRecordSchema, SimulationBusinessEntitySchema, SimulationEntityChangeSchema, SimulationBusinessDraftSchema, SimulationBusinessRecordSchema, SimulationPositionEffectDraftSchema, SimulationPositionEffectRecordSchema, SimulationPositionAdvanceDraftSchema, SimulationPositionAdvanceRecordSchema, SimulationValveEffectDraftSchema, SimulationValveEffectRecordSchema, SimulationPumpEffectDraftSchema, SimulationPumpEffectRecordSchema, SimulationIntakePumpDraftSchema, SimulationIntakePumpRecordSchema, SimulationCleanWaitDraftSchema, SimulationCleanWaitRecordSchema, SimulationCleanParallelDraftSchema, SimulationCleanParallelRecordSchema, SimulationCleanCycleDraftSchema, SimulationCleanCycleRecordSchema, SimulationCleanCompletionDraftSchema, SimulationCleanCompletionRecordSchema, SimulationTitrationSegmentReserveDraftSchema, SimulationTitrationSegmentSettleDraftSchema, SimulationTitrationSegmentDraftSchema, SimulationTitrationSegmentRecordSchema } from "../dist/contracts/src/simulation-commit.js";
import { TaskBusinessDraftSchema, TaskBusinessRecordSchema, TaskEntityChangeSchema, LocalTaskPayloadSchema, TaskAcceptedPayloadSchema } from "../dist/contracts/src/task-commit.js";
import { TaskPositionRefreshDraftSchema, TaskPositionRefreshRecordSchema } from "../dist/contracts/src/task-position-refresh.js";
import { DeviceStateDraftSchema, DeviceStateRecordSchema } from "../dist/contracts/src/device-state-commit.js";
import { SimulationLiquidResetDraftSchema, SimulationLiquidResetRecordSchema } from "../dist/contracts/src/simulation-liquid-reset.js";
import { WaterBatchDraftSchema, WaterIntakeDraftSchema, WaterCompletionDraftSchema, WaterBatchRecordSchema, WaterIntakeRecordSchema, WaterCompletionRecordSchema,
  WaterBeginPreCleanDraftSchema, WaterBeginPreCleanRecordSchema, WaterContinuePreCleanDraftSchema, WaterContinuePreCleanRecordSchema,
  WaterLifecycleDraftSchema, WaterLifecycleRecordSchema } from "../dist/contracts/src/water-lifecycle-commit.js";
import { ShakeCompletionDraftSchema, ShakeCompletionRecordSchema } from "../dist/contracts/src/shake-completion-commit.js";
import { createValidator } from "../dist/contracts/src/validation.js";
import { DropwiseDispositionDraftSchema, DropwiseDispositionRecordSchema, DropwiseInspectionDraftSchema, DropwiseInspectionRecordSchema, DropwiseIntakeDraftSchema, DropwiseIntakeRecordSchema, DropwiseTargetDraftSchema, DropwiseTargetRecordSchema, DropwiseBatchFinishDraftSchema, DropwiseBatchFinishRecordSchema, DropwiseNextPortionDraftSchema, DropwiseNextPortionRecordSchema, DropwisePostCleanCycleDraftSchema, DropwisePostCleanCycleRecordSchema, DropwiseCompletionDraftSchema, DropwiseCompletionRecordSchema, DropwiseLifecycleDraftSchema, DropwiseLifecycleRecordSchema } from "../dist/contracts/src/dropwise-lifecycle-commit.js";
import { TaskLogEntrySchema, TaskLogsGetInputSchema, TaskLogsPageSchema } from "../dist/contracts/src/task-log.js";
import { AddInspectionDraftSchema, AddInspectionRecordSchema, AddIntakeDraftSchema, AddIntakeRecordSchema, AddTargetDraftSchema, AddTargetRecordSchema, AddBatchFinishDraftSchema, AddBatchFinishRecordSchema, AddLifecycleDraftSchema, AddLifecycleRecordSchema, AddCompletionDraftSchema, AddCompletionRecordSchema, AddPreCleanCycleDraftSchema, AddPreCleanCycleRecordSchema } from "../dist/contracts/src/add-lifecycle-commit.js";
import { VisionRecorderSchema, VisionRecordingSchema, VisionProjectGetInputSchema, VisionProjectInputSchema, VisionProjectContentSchema, VisionProjectSnapshotSchema, VisionModelSnapshotSchema } from "../dist/contracts/src/vision-project.js";
import { TitrationSegmentRequestSchema } from "../dist/contracts/src/titration-segment.js";
import { InitialVisionWindowDraftSchema, InitialVisionWindowRecordSchema, NextVisionWindowDraftSchema, NextVisionWindowRecordSchema, RefillVisionWindowDraftSchema, RefillVisionWindowRecordSchema, VisionWindowDraftSchema, VisionWindowRecordSchema } from "../dist/contracts/src/vision-window-commit.js";
import { ResumeVisionWindowDraftSchema, ResumeVisionWindowRecordSchema, TitrationResumeInputSchema } from "../dist/contracts/src/vision-window-commit.js";
import { VisionReadyObservationDraftSchema, VisionReadyObservationRecordSchema } from "../dist/contracts/src/vision-ready-observation.js";
import { VisionArtifactPageSchema, VisionArtifactReportSchema, VisionArtifactRecordSchema, SavedVisionArtifactSchema } from "../dist/contracts/src/vision-artifact.js";
import { VisionResultReportSchema, VisionResultRecordSchema, SavedVisionResultSchema, VisionResultsPageSchema } from "../dist/contracts/src/vision-result.js";
import { VisionBindingSchema, VisionReadySchema } from "../dist/contracts/src/vision-session.js";
import { BatchConcentrationSnapshotSchema, TaskAcceptanceResourcesSchema } from "../dist/contracts/src/task-acceptance-resources.js";

import { ServiceConfigSchema } from "../dist/contracts/src/service-config.js";
import { SourceCatalogSchema, InitialInventoryViewSchema, RuntimeInitializationResultSchema } from "../dist/contracts/src/runtime-initialization.js";

import { RuntimeServiceResultSchema } from "../dist/contracts/src/runtime-service.js";

import { TitrationBudgetRevisionInputSchema, TitrationBudgetRevisionDraftSchema, TitrationBudgetRevisionRecordSchema } from "../dist/contracts/src/titration-budget-revision.js";

import { DropwiseResidueDispositionSchema, TitrationResidueDispositionSchema } from "../dist/contracts/src/titration-residue.js";
import { DropwiseResumeInputSchema, ManagementResumeInputSchema, TitrationManagementResumeInputSchema, TaskResumeHttpSchema, TitrationBudgetManagementHttpSchema, TitrationBudgetManagementInputSchema } from "../dist/contracts/src/titration-management.js";

const schemas = {
  TaskResumeHttp: TaskResumeHttpSchema,
  TitrationBudgetManagementHttp: TitrationBudgetManagementHttpSchema,
  TitrationBudgetManagementInput: TitrationBudgetManagementInputSchema,
  TitrationBudgetRevisionInput: TitrationBudgetRevisionInputSchema,
  TitrationBudgetRevisionDraft: TitrationBudgetRevisionDraftSchema,
  TitrationBudgetRevisionRecord: TitrationBudgetRevisionRecordSchema,
  TitrationRefillDraft: TitrationRefillDraftSchema,
  TitrationRefillRecord: TitrationRefillRecordSchema,
  TitrationFinalReviewStartDraft: TitrationFinalReviewStartDraftSchema,
  TitrationFinalReviewStartRecord: TitrationFinalReviewStartRecordSchema,
  TitrationFinalReviewResolutionDraft: TitrationFinalReviewResolutionDraftSchema,
  TitrationFinalReviewResolutionRecord: TitrationFinalReviewResolutionRecordSchema,
  TitrationResidueDraft: TitrationResidueDraftSchema,
  TitrationResidueRecord: TitrationResidueRecordSchema,
  DropwiseResidueDisposition: DropwiseResidueDispositionSchema,
  DropwiseResumeInput: DropwiseResumeInputSchema,
  ManagementResumeInput: ManagementResumeInputSchema,
  DropwiseDispositionDraft: DropwiseDispositionDraftSchema,
  DropwiseDispositionRecord: DropwiseDispositionRecordSchema,
  TitrationResidueDisposition: TitrationResidueDispositionSchema,
  TitrationManagementResumeInput: TitrationManagementResumeInputSchema,
  TitrationDispositionDraft: TitrationDispositionDraftSchema,
  TitrationDispositionRecord: TitrationDispositionRecordSchema,
  TitrationCleanCycleDraft: TitrationCleanCycleDraftSchema,
  TitrationVisionControlDraft: TitrationVisionControlDraftSchema,
  TitrationVisionControlRecord: TitrationVisionControlRecordSchema,
  TitrationCleanCycleRecord: TitrationCleanCycleRecordSchema,
  TitrationCompletionDraft: TitrationCompletionDraftSchema,
  TitrationCompletionRecord: TitrationCompletionRecordSchema,
  TitrationSegmentRequest: TitrationSegmentRequestSchema,
  SimulationTitrationSegmentReserveDraft: SimulationTitrationSegmentReserveDraftSchema,
  SimulationTitrationSegmentSettleDraft: SimulationTitrationSegmentSettleDraftSchema,
  SimulationTitrationSegmentDraft: SimulationTitrationSegmentDraftSchema,
  SimulationTitrationSegmentRecord: SimulationTitrationSegmentRecordSchema,
  InitialVisionWindowDraft: InitialVisionWindowDraftSchema,
  InitialVisionWindowRecord: InitialVisionWindowRecordSchema,
  NextVisionWindowDraft: NextVisionWindowDraftSchema,
  NextVisionWindowRecord: NextVisionWindowRecordSchema,
  RefillVisionWindowDraft: RefillVisionWindowDraftSchema,
  RefillVisionWindowRecord: RefillVisionWindowRecordSchema,
  TitrationResumeInput: TitrationResumeInputSchema,
  ResumeVisionWindowDraft: ResumeVisionWindowDraftSchema,
  ResumeVisionWindowRecord: ResumeVisionWindowRecordSchema,
  VisionWindowDraft: VisionWindowDraftSchema,
  VisionWindowRecord: VisionWindowRecordSchema,
  VisionReadyObservationDraft: VisionReadyObservationDraftSchema,
  VisionReadyObservationRecord: VisionReadyObservationRecordSchema,
  VisionBinding: VisionBindingSchema,
  VisionReady: VisionReadySchema,
  VisionArtifactPage: VisionArtifactPageSchema,
  VisionArtifactReport: VisionArtifactReportSchema,
  VisionArtifactRecord: VisionArtifactRecordSchema,
  SavedVisionArtifact: SavedVisionArtifactSchema,
  VisionResultsPage: VisionResultsPageSchema,
  VisionResultReport: VisionResultReportSchema,
  VisionResultRecord: VisionResultRecordSchema,
  SavedVisionResult: SavedVisionResultSchema,
  TitrationTargetDraft: TitrationTargetDraftSchema,
  TitrationTargetRecord: TitrationTargetRecordSchema,
  TitrationIntakeDraft: TitrationIntakeDraftSchema,
  TitrationIntakeRecord: TitrationIntakeRecordSchema,
  TitrationInspectionDraft: TitrationInspectionDraftSchema,
  TitrationInspectionRecord: TitrationInspectionRecordSchema,
  TitrationLifecycleDraft: TitrationLifecycleDraftSchema,
  TitrationLifecycleRecord: TitrationLifecycleRecordSchema,
  DropwisePostCleanCycleDraft: DropwisePostCleanCycleDraftSchema,
  DropwisePostCleanCycleRecord: DropwisePostCleanCycleRecordSchema,
  DropwiseCompletionDraft: DropwiseCompletionDraftSchema,
  DropwiseCompletionRecord: DropwiseCompletionRecordSchema,
  DropwiseNextPortionDraft: DropwiseNextPortionDraftSchema,
  DropwiseNextPortionRecord: DropwiseNextPortionRecordSchema,
  DropwiseBatchFinishDraft: DropwiseBatchFinishDraftSchema,
  DropwiseBatchFinishRecord: DropwiseBatchFinishRecordSchema,
  DropwiseTargetDraft: DropwiseTargetDraftSchema,
  DropwiseTargetRecord: DropwiseTargetRecordSchema,
  DropwiseIntakeDraft: DropwiseIntakeDraftSchema,
  DropwiseIntakeRecord: DropwiseIntakeRecordSchema,
  DropwiseLifecycleDraft: DropwiseLifecycleDraftSchema,
  DropwiseLifecycleRecord: DropwiseLifecycleRecordSchema,
  DropwiseInspectionDraft: DropwiseInspectionDraftSchema,
  DropwiseInspectionRecord: DropwiseInspectionRecordSchema,
  ShakeCompletionDraft: ShakeCompletionDraftSchema,
  ShakeCompletionRecord: ShakeCompletionRecordSchema,
  TaskLogEntry: TaskLogEntrySchema,
  TaskLogsGetInput: TaskLogsGetInputSchema,
  TaskLogsPage: TaskLogsPageSchema,
  TaskLogsResponse: TaskLogsResponseSchema,
  AddPreCleanCycleDraft: AddPreCleanCycleDraftSchema,
  AddPreCleanCycleRecord: AddPreCleanCycleRecordSchema,
  AddInspectionDraft: AddInspectionDraftSchema,
  AddInspectionRecord: AddInspectionRecordSchema,
  AddCompletionDraft: AddCompletionDraftSchema,
  AddCompletionRecord: AddCompletionRecordSchema,
  AddBatchFinishDraft: AddBatchFinishDraftSchema,
  AddBatchFinishRecord: AddBatchFinishRecordSchema,
  AddTargetDraft: AddTargetDraftSchema,
  AddTargetRecord: AddTargetRecordSchema,
  StartupInspectionDraft: StartupInspectionDraftSchema,
  StartupInspectionRecord: StartupInspectionRecordSchema,
  StartupPreparationReserveDraft: StartupPreparationReserveDraftSchema,
  StartupPreparationReserveRecord: StartupPreparationReserveRecordSchema,
  StartupPreparationSettleDraft: StartupPreparationSettleDraftSchema,
  StartupPreparationSettleRecord: StartupPreparationSettleRecordSchema,
  StartupArmReserveDraft: StartupArmReserveDraftSchema,
  StartupArmReserveRecord: StartupArmReserveRecordSchema,
  StartupArmSettleDraft: StartupArmSettleDraftSchema,
  StartupArmSettleRecord: StartupArmSettleRecordSchema,
  StartupLifecycleDraft: StartupLifecycleDraftSchema,
  StartupLifecycleRecord: StartupLifecycleRecordSchema,
  AddLifecycleDraft: AddLifecycleDraftSchema,
  AddLifecycleRecord: AddLifecycleRecordSchema,
  AddIntakeDraft: AddIntakeDraftSchema,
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
  WaterIntakeDraft: WaterIntakeDraftSchema,
  WaterIntakeRecord: WaterIntakeRecordSchema,
  WaterBatchDraft: WaterBatchDraftSchema,
  WaterCompletionDraft: WaterCompletionDraftSchema,
  WaterBatchRecord: WaterBatchRecordSchema,
  WaterCompletionRecord: WaterCompletionRecordSchema,
  WaterBeginPreCleanDraft: WaterBeginPreCleanDraftSchema,
  WaterBeginPreCleanRecord: WaterBeginPreCleanRecordSchema,
  WaterContinuePreCleanDraft: WaterContinuePreCleanDraftSchema,
  WaterContinuePreCleanRecord: WaterContinuePreCleanRecordSchema,
  WaterLifecycleDraft: WaterLifecycleDraftSchema,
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
  DeviceStateDraft: DeviceStateDraftSchema,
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
  LabDataSchemaQuery: LabDataSchemaQuerySchema,
  LabDataSchemaResponse: LabDataSchemaResponseSchema,
  ...Object.fromEntries(Object.entries(labDataSchemas).map(([name, schema]) => [`LabData.${name}`, schema])),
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
  TaskView: TaskQueryViewSchema,
  PrunedTaskView: PrunedTaskViewSchema,
  RequestRecord: RequestRecordSchema,
  ServiceSnapshot: ServiceSnapshotSchema,
  TaskSubmitHttp: TaskSubmitHttpSchema,
  TaskControlHttp: TaskControlHttpSchema,
  TaskControlView: TaskControlViewSchema,
  ConfigResponse: ConfigResponseSchema,
  ConfigReloadHttp: ConfigReloadHttpSchema,
  ConfigReloadReceipt: ConfigReloadReceiptSchema,
  ServiceResponse: ServiceResponseSchema,
  SegmentPublishedRecord: SegmentPublishedRecordSchema,
  DeviceListResponse: DeviceListResponseSchema,
  LabPartRecord: LabPartRecordSchema,
  LabSealRecord: LabSealRecordSchema,
  LabChangesHttp: LabChangesHttpSchema,
  LabCommitRecord: LabCommitRecordSchema,
  LabImportFile: LabImportFileSchema,
  LabImportLimits: LabImportLimitsSchema,
  LabImportHttp: LabImportHttpSchema,
  LabImportReceipt: LabImportReceiptSchema,
  LabImportInput: LabImportInputSchema,
  LabImportPreview: LabImportPreviewSchema,
  LabExportDocument: LabExportDocumentSchema,
  LabExportHttp: LabExportHttpSchema,
  LabExportRecord: LabExportRecordSchema,
  LabExportReceipt: LabExportReceiptSchema,
  LabChangesInput: LabChangesInputSchema,
  LabChangesPreview: LabChangesPreviewSchema,
  LabChangesPreviewResponse: LabChangesPreviewResponseSchema,
  LabDataRead: LabDataReadSchema,
  CatalogQuery: CatalogQuerySchema,
  CatalogPage: CatalogPageSchema,
  CatalogResponse: CatalogResponseSchema,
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
  ApiWriteResponse: ApiWriteResponseSchema,
  Calibration: CalibrationSchema,
  SimulationProfile: SimulationProfileSchema,
  SimulationSnapshot: SimulationSnapshotSchema,
  FieldManifest: FieldManifestSchema,
  FieldHandover: FieldHandoverSchema,
  FieldHandoverDraft: FieldHandoverDraftSchema,
  FieldHandoverRecord: FieldHandoverRecordSchema,
  FieldInitializationDraft: FieldInitializationDraftSchema,
  FieldInitializationRecord: FieldInitializationRecordSchema,
  PlanLimits: PlanLimitsSchema,
  PlanIssue: PlanIssueSchema,
  PlanAnalysis: PlanAnalysisSchema,
  PlanAnalysisResult: PlanAnalysisResultSchema,
  SnapshotValidationIssue: SnapshotValidationIssueSchema,
  SnapshotValidationIssues: SnapshotValidationIssuesSchema,
  CompactBusinessRecord: CompactBusinessRecordSchema,
  HeartbeatWindowRecord: HeartbeatWindowRecordSchema,
  HeartbeatFailureRecord: HeartbeatFailureRecordSchema,
  RegisteredRecord: RegisteredRecordSchema,
  SendIntentRecord: SendIntentRecordSchema,
  DeviceObservation: DeviceObservationSchema,
  DeviceObservationRecord: DeviceObservationRecordSchema,
  FactDraft: FactDraftSchema,
  SimulationBusinessEntity: SimulationBusinessEntitySchema,
  SimulationEntityChange: SimulationEntityChangeSchema,
  SimulationBusinessDraft: SimulationBusinessDraftSchema,
  SimulationBusinessRecord: SimulationBusinessRecordSchema,
  RecoveryDraft: RecoveryDraftSchema,
  RecoveryRecord: RecoveryRecordSchema,
  TailQuarantineEvidence: TailQuarantineEvidenceSchema,
  TailQuarantinePayload: TailQuarantinePayloadSchema,
  TailQuarantineRecord: TailQuarantineRecordSchema,
  TaskBusinessDraft: TaskBusinessDraftSchema,
  TaskBusinessRecord: TaskBusinessRecordSchema,
  TaskEntityChange: TaskEntityChangeSchema,
  LocalTaskPayload: LocalTaskPayloadSchema,
  TaskAcceptedPayload: TaskAcceptedPayloadSchema,
  VisionRecorder: VisionRecorderSchema,
  VisionRecording: VisionRecordingSchema,
  VisionProjectInput: VisionProjectInputSchema,
  VisionCapabilitiesResponse: VisionCapabilitiesResponseSchema,
  VisionProjectListInput: VisionProjectListInputSchema,
  VisionProjectListResponse: VisionProjectListResponseSchema,
  VisionProjectGetInput: VisionProjectGetInputSchema,
  VisionProjectResponse: VisionProjectResponseSchema,
  VisionModelGetInput: VisionModelGetInputSchema,
  VisionModelListInput: VisionModelListInputSchema,
  VisionModelResponse: VisionModelResponseSchema,
  VisionModelListResponse: VisionModelListResponseSchema,
  VisionProjectPreviewResponse: VisionProjectPreviewResponseSchema,
  CredentialReceipt: CredentialReceiptSchema,
  CredentialUpdateHttp: CredentialUpdateHttpSchema,
  VisionProjectVersionHttp: VisionProjectVersionHttpSchema,
  VisionProjectCommitRecord: VisionProjectCommitRecordSchema,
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
