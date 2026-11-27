import type { ResourcePhysicalState } from "../../../../contracts/src/simulation-device.js";
import { ReconciliationScope } from "../../../../contracts/src/reconciliation-query.js";
import { requiredActionResources } from "../../domain/startup-resources.js";
import { CounterSource } from "../../../../contracts/src/device-results.js";
import { CalibrationBlockerKind, type CalibrationBlocker } from "../../../../contracts/src/workbench-calibration.js";
import { LabDataSchemaName } from "../../../../contracts/src/lab-data.js";
import { JournalEventType } from "../../../../contracts/src/journal-schema.js";
import { randomUUID } from "node:crypto";
import { ApiErrorCode, StartupStatus, type ApiError } from "../../../../contracts/src/runtime.js";
import { RuntimeStartupBlockReason } from "../../../../contracts/src/runtime-service.js";
import { StorageStatus } from "../../../../contracts/src/service-requests.js";
import type { ServiceSnapshot } from "../../../../contracts/src/service-requests.js";
import { DeviceMode } from "../../../../contracts/src/simulation.js";
import { ServiceApplication } from "../../application/service-application.js";
import type { ServiceApplicationOptions } from "../../application/service-application.js";
import { UvTaskExecutor } from "../../application/tasks/actions/uv-task-executor.js";
import { WaterDriver } from "../../application/tasks/transfer/water/index.js";
import { StandaloneCleanDriver } from "../../application/tasks/cleaning/index.js";
import { ShakeDriver } from "../../application/tasks/actions/shake-driver.js";
import { AddDriver } from "../../application/tasks/transfer/add/index.js";
import { DropwiseDriver } from "../../application/tasks/transfer/dropwise/index.js";
import { StartupDriver } from "../../application/tasks/actions/startup-driver.js";
import { TitrationRunDriver } from "../../application/tasks/titration/titration-run-driver.js";
import { VisionSocket } from "../../service/vision-socket.js";
import { SocketVisionPort } from "../../service/socket-vision-port.js";
import { ExternalVisionProcess } from "../../service/external-vision-process.js";
import { RuntimeSimulatedDevice, type RuntimeSimulatedDeviceOptions } from "./runtime-simulated-device.js";
import { RuntimeFailureLog } from "../../domain/runtime-failures.js";
import { RuntimeCalibrationRecords, calibrationSnapshotRefs, fixtureSnapshot, withSyringeSpeedSettings } from "./runtime-calibration-records.js";
import { RuntimeFieldDevice } from "./field-device.js";
import { PicoOwnership } from "../platform/pico-ownership.js";
import { RequestAdmission } from "../../service/request-admission.js";
import { PublicationReadCode, PublicationReadPhase } from "../persistence/publication-types.js";
import { isFileMissingOnOpen } from "../persistence/read-publication-file.js";
import { recoverRuntimeJournal } from "./recover-runtime-journal.js";
import { RuntimeRecoveryCode, RuntimeRecoveryPhase, RuntimeRecoveryStatus } from "./runtime-recovery-types.js";
import type { RuntimeRecoveryResult } from "./runtime-recovery-types.js";
import { ReadOnlyApplicationHost, RuntimeApplicationHost, RuntimeApplicationStartup, RuntimeApplicationStartupError } from "./runtime-service-application.js";
import type { FailedRuntimeRecovery, RuntimeApplicationContext } from "./runtime-service-application.js";
import { RuntimeClock } from "./runtime-wait-clock.js";
import { RuntimeTaskLogs } from "./runtime-task-logs.js";
import { RuntimeJournalArchives } from "./runtime-journal-archives.js";
import { RuntimeLayoutCursorCodec } from "./runtime-layout-cursor.js";
import { RuntimeArtifactContent } from "./runtime-artifact-content.js";
import { RuntimeLabExports } from "./runtime-lab-exports.js";
import { RuntimeConfigReload } from "./runtime-config-reload.js";
import { RuntimeCredentialUpdates } from "./runtime-credential-updates.js";
import { RuntimeLabCatalog } from "./runtime-lab-catalog.js";
import { prepareVisionArtifactDirectory, verifyVisionArtifact } from "./runtime-vision-artifacts.js";
import { RuntimeVisionProjects } from "./runtime-vision-projects.js";
import { createDefaultVisionRecording } from "../../../../contracts/src/vision-project.js";
import { startRuntimeCameras } from "./runtime-cameras.js";
import type { CameraSource } from "../../ports/camera.js";
import type { ServiceCameras } from "../../application/service-cameras.js";
import { ServiceStandardCurve } from "../../application/service-standard-curve.js";
import { ClientPurpose } from "../../../../contracts/src/common.js";
import { GENESIS_HASH } from "../persistence/journal-codec.js";
import type { DiagnosticView, StorageDiagnostic } from "../../../../contracts/src/storage-fault-diagnostics.js";
import { storageDiagnostics } from "./storage-fault-diagnostics.js";
import { configuredFieldSnapshot, FieldProfileError, RuntimeFieldProfile, verifyFieldProfile } from "./runtime-field-profile.js";

type ReadyRecovery = Extract<RuntimeRecoveryResult, { status: RuntimeRecoveryStatus.Ready }>;
function executionLabCatalog({ configuration, writer }: ReadyRecovery): RuntimeLabCatalog {
  const shared = configuration.snapshot.layout.layout_id.toLowerCase() === configuration.catalog.layout.record.layout_id.toLowerCase();
  return new RuntimeLabCatalog(configuration.catalog, () => writer.readLabCatalog(), shared ? {
    readInventory: id => writer.peekInventory(id), revision: () => writer.inventoryRevision,
  } : undefined);
}
function diagnosticOnly(failure: FailedRuntimeRecovery): boolean {
  if (failure.close_fault || failure.detail.read_fault || failure.code === RuntimeRecoveryCode.UnexpectedFailure) return false;
  if (failure.phase === RuntimeRecoveryPhase.Configuration) return failure.code === RuntimeRecoveryCode.ValidationFailed;
  if (failure.phase !== RuntimeRecoveryPhase.Read) return false;
  const error = failure.detail.read_error;
  if (error?.detail && isFileMissingOnOpen(error.detail)) {
    return error.phase === PublicationReadPhase.Segments || error.phase === PublicationReadPhase.Baseline;
  }
  return error?.code !== PublicationReadCode.FileFailed && !error?.detail?.platform_fault && !error?.detail?.close_fault;
}
function deviceFactories(device: RuntimeSimulatedDevice, service_instance_id: string, device_id: string): Pick<ServiceApplicationOptions,
  "uv_factory" | "water_factory" | "add_factory" | "dropwise_factory" | "start_factory" | "shake_factory" | "clean_factory"> {
  const options = { get device() { return device.port; }, recorder: device.policy, authorization: () => device.policy.authorization(),
    service_instance_id, device_id, now: Date.now, next_id: randomUUID };
  return {
    uv_factory: ({ store, serial, snapshot }) => new UvTaskExecutor({ ...options, store, serial, snapshot_refs: calibrationSnapshotRefs(snapshot) }),
    water_factory: ({ store, snapshot }) => new WaterDriver({ ...options, store, snapshot_refs: calibrationSnapshotRefs(snapshot) }),
    add_factory: ({ store, snapshot }) => new AddDriver({ ...options, store, snapshot_refs: calibrationSnapshotRefs(snapshot) }),
    dropwise_factory: ({ store, snapshot }) => new DropwiseDriver({ ...options, store, snapshot_refs: calibrationSnapshotRefs(snapshot) }),
    start_factory: ({ store, snapshot }) => new StartupDriver({ ...options, store, snapshot_refs: calibrationSnapshotRefs(snapshot) }),
    shake_factory: ({ store, snapshot }) => new ShakeDriver({ ...options, store, snapshot_refs: calibrationSnapshotRefs(snapshot) }),
    clean_factory: ({ store, snapshot }) => new StandaloneCleanDriver({ ...options, store, snapshot_refs: calibrationSnapshotRefs(snapshot) }),
  };
}
class RecoveredServiceApplicationHost extends RuntimeApplicationHost {
  override readonly startup_status = StartupStatus.Ready;
  private reconciliationDevice: RuntimeSimulatedDevice | undefined;
  private readonly reload: RuntimeConfigReload;
  override publicConfig() {
    const { schema_version, data, serial, devices, calibration, actions, vision, media, timeouts, limits, persistence, access, editors } = this.recovery.configuration.config;
    return { config_revision: this.reload.revision, schema_version, devices, calibration, actions, timeouts, limits, persistence, access,
      data: { simulation_device_id: data.simulation_device_id, format_version: data.format_version },
      serial: { baud_rate: serial.baud_rate, device_configured: serial.device_instance_id !== null },
      vision: { executable_configured: vision.executable !== null, working_directory_configured: vision.working_directory !== null,
        model_directory_configured: vision.model_directory !== null, launch_in_mock: vision.launch_in_mock ?? false },
      media: { video_encoder_configured: media.video_encoder !== null,
        recording_defaults: media.recording_defaults ?? createDefaultVisionRecording() },
      editors: { xlsx_executable_configured: editors.xlsx_executable !== null } };
  }
  override get importBytes(): number { return this.recovery.configuration.config.limits.import_bytes; }
  override readonly application: ServiceApplication;
  private readonly clock = new RuntimeClock();
  private readonly shutdown = new AbortController();
  private enabled = false;
  private maintenance?: ReturnType<typeof setTimeout>;
  private maintaining: Promise<void> | null = null;
  private rescheduleMaintenance(): void {
    clearTimeout(this.maintenance);
    if (!this.maintaining) this.scheduleMaintenance(this.recovery.configuration.config.persistence.maintenance_interval_ms);
  }
  private scheduleMaintenance(interval: number, remaining = interval): void {
    if (this.shutdown.signal.aborted) return;
    const delay = Math.min(remaining, 2147483647);
    this.maintenance = setTimeout(() => {
      if (delay < remaining) { this.scheduleMaintenance(interval, remaining - delay); return; }
      this.maintaining = this.recovery.writer.maintainRetention().then(() => this.scheduleArchives()).finally(() => {
        this.maintaining = null;
        this.rescheduleMaintenance();
      });
    }, delay);
    this.maintenance.unref();
  }
  private readonly vision: VisionSocket | undefined;
  constructor(private readonly context: RuntimeApplicationContext, private readonly recovery: ReadyRecovery, private readonly device: RuntimeSimulatedDevice | null,
    private readonly archives: RuntimeJournalArchives, private readonly mode: DeviceMode.Simulated | DeviceMode.PicoBench | DeviceMode.PicoField,
    private readonly calibrationRecords: RuntimeCalibrationRecords, private readonly cameraService?: ServiceCameras) {
    super(recovery.authority);
    const { writer, configuration } = recovery, { config } = configuration;
    const admissionLimits = () => ({ normal: config.limits.request_records, control: config.limits.emergency_records });
    const admission = new RequestAdmission(context.service_instance_id, admissionLimits());
    this.reload = new RuntimeConfigReload(context.files, config, timerChanged => {
      admission.setLimits(admissionLimits());
      if (timerChanged) this.rescheduleMaintenance();
    });
    const labCatalog = executionLabCatalog(recovery);
    const usesLabSources = configuration.snapshot.layout.layout_id.toLowerCase() === configuration.catalog.layout.record.layout_id.toLowerCase();
    const executionSnapshot = () => {
      const catalog = labCatalog.read();
      return fixtureSnapshot(calibrationRecords.snapshot, catalog.layout.record, catalog.sources.rows);
    };
    const artifacts = new RuntimeArtifactContent(context.files, id => writer.peekVisionArtifact(id));
    const visionProjects = new RuntimeVisionProjects(configuration.resources, writer);
    this.vision = device && (configuration.resources.models.length > 0 || configuration.resources.projects.length > 0) ? new VisionSocket({
      message_bytes: config.limits.message_bytes, ws_frames: config.limits.ws_frames, ws_bytes: config.limits.ws_bytes,
      heartbeat_timeout_ms: config.timeouts.vision_heartbeat_timeout_ms,
    }) : undefined;
    const visionPort = this.vision ? new SocketVisionPort(this.vision, binding => prepareVisionArtifactDirectory(context.files, binding),
      new ExternalVisionProcess(config.vision, context.runtime_identity.canonical_path), { result: writer.recordVisionResult.bind(writer),
        artifact: (binding, request, report, current) => writer.recordVisionArtifact(binding, request, report, current,
          () => verifyVisionArtifact(context.files, binding, report.artifact, current)) }, config.vision.launch_in_mock ?? false) : undefined;
    const titration_factory: ServiceApplicationOptions["titration_factory"] = device && visionPort ? input => new TitrationRunDriver({
      store: { ...input.store, status: () => writer.status(),
        recordVisionReady: writer.recordVisionReady.bind(writer), openVisionWindow: writer.openVisionWindow.bind(writer),
        resumeTitrationWindow: writer.resumeTitrationWindow.bind(writer), reviseAndResumeTitration: writer.reviseAndResumeTitration.bind(writer),
        readLatestVisionWindow: writer.readLatestVisionWindow.bind(writer), readTitrationSegment: writer.readTitrationSegment.bind(writer),
        readTitrationRefill: writer.readTitrationRefill.bind(writer),
        reserveTitrationSegment: (...args) => input.serial.run(() => writer.reserveTitrationSegment(...args)),
        settleNotSentTitrationSegment: writer.settleNotSentTitrationSegment.bind(writer),
        settleTitrationSegmentBatch: writer.settleTitrationSegmentBatch.bind(writer),
        startTitrationRefill: (...args) => input.serial.run(() => writer.startTitrationRefill(...args)),
        openRefillVisionWindow: writer.openRefillVisionWindow.bind(writer),
        openNextVisionWindow: writer.openNextVisionWindow.bind(writer), resolveTitrationFinalReview: writer.resolveTitrationFinalReview.bind(writer),
        timeoutTitrationFinalReview: writer.timeoutTitrationFinalReview.bind(writer), checkTitrationResidue: writer.checkTitrationResidue.bind(writer),
        completeTitration: writer.completeTitration.bind(writer) },
      device: device.port, recorder: device.policy, authorization: () => device.policy.authorization(), service_instance_id: context.service_instance_id,
      device_id: config.data.simulation_device_id, snapshot_refs: calibrationSnapshotRefs(input.snapshot), now: Date.now, next_id: randomUUID,
      clock: this.clock, vision: visionPort, client: visionPort, ...(cameraService ? { cameras: cameraService } : {}), stopIdle: () => device.stopIdle(),
      saveVisionControl: (...args) => input.serial.run(() => writer.saveTitrationVisionControl(...args)),
      ...(input.control_signal ? { control_signal: input.control_signal } : {}),
      ...(input.wait_for_control ? { wait_for_control: input.wait_for_control } : {}),
      vision_ready_timeout_ms: config.timeouts.vision_ready_timeout_ms,
    }) : undefined;
    const fieldSnapshot = calibrationRecords.snapshot;
    const recoveryOnly = !device && fieldSnapshot.hardware_verified && fieldSnapshot.instance_id === config.serial.device_instance_id
      && fieldSnapshot.device_id === config.data.simulation_device_id;
    const canReconnectCase = () => recoveryOnly && this.journalWritable() && writer.canConnectForReconciliation(config.data.simulation_device_id);
    const factories = device === null ? {} : { ...deviceFactories(device, context.service_instance_id, config.data.simulation_device_id),
      capture_reconciliation_state: device.captureReconciliationState.bind(device), confirm_residue_reference: device.confirmResidueReference.bind(device) };
    this.application = new ServiceApplication({ service_instance_id: context.service_instance_id, simulation_device_id: config.data.simulation_device_id,
      runtime_failures: device?.failures ?? new RuntimeFailureLog(context.onRuntimeFailure),
      ...(mode === DeviceMode.PicoField && { field_admission: (plan, allowEmptyReadback = false) => {
        const snapshot = executionSnapshot(), a = snapshot.actions;
        if (!requiredActionResources(plan.move_list, a.standalone_clean_route, a.attached_clean_route, snapshot.device_mode).length) {
          return writer.hasUnsettledDeviceWork() || writer.peekDevice(config.data.simulation_device_id)?.value.unresolved_effects.length ||
            writer.listReconciliations(ReconciliationScope.Open).length ? ["stop"] : [];
        }
        return device?.healthy() && device.field ? device.field.missing(plan, snapshot, device.syringeCalibrationPosition(device.field.snapshot) !== null, allowEmptyReadback)
          : [device?.calibrationAdmissionBlocker() ?? "device"];
      }, prepare_field_admission: async () => {
        if (device?.healthy()) await device.prepareEmptyHandover();
      } }),
      purpose_can_submit: purpose => this.authority.purposeCanSubmit(purpose),
      ...(visionPort && { vision_available: (mock: boolean) => visionPort.availableForPlan(mock) }),
      ...(device && { device_available: () => device.healthy() }),
      mcp_field_submit_enabled: () => config.access.mcp_field_submit_enabled === true,
      initial_active_task_id: writer.unfinishedTaskIds()[0] ?? null, admission, store: writer,
      read_task_receipt: (purpose, id) => writer.readTaskReceipt(purpose, id),
      authorize: (principal, capability) => this.authority.authorize(principal, capability), validateCurrentIdentity: principal => this.authority.validateCurrentIdentity(principal),
      clock: this.clock, uuid: randomUUID, storage: () => ({ writable: this.writable(), storage_epoch: writer.status().storage_epoch }),
      lab_exports: new RuntimeLabExports(context.files, writer, context.runtime_identity, () => config.limits),
      prepare_config_reload: async expected => this.journalWritable() ? this.reload.prepare(expected)
        : { code: ApiErrorCode.StorageUnavailable, message: "当前服务无法重载配置。", details: null },
      credential_updates: new RuntimeCredentialUpdates(context.files, this.authority, () => this.journalWritable()),
      lab_change_limit: () => config.limits.import_records,
      catalog: () => labCatalog.read(),
      lab_writer: { writable: () => this.journalWritable(), commit: (payload, correlation, authorized) => {
        const before = labCatalog.read();
        const layoutBasis = payload.changes.some(change => change.section === LabDataSchemaName.Layout) ? { layout_base_hash: configuration.catalog.layout.hash } : {};
        const inventoryBasis = payload.changes.some(change => change.section === LabDataSchemaName.Inventory) ? { inventory_base_hash: configuration.catalog.inventory.hash } : {};
        return writer.recordLabChanges({ event_type: JournalEventType.LabDataCommitted, correlation,
          payload: { ...payload, ...(usesLabSources && { execution_inventory: true }), base_hash: configuration.catalog.drugs.hash, ...layoutBasis, ...inventoryBasis } },
        () => authorized() && labCatalog.read() === before);
      } },
      resources: () => {
        const resources = visionProjects.resources();
        const batches = usesLabSources ? labCatalog.read().batches.rows.map(({ batch_id, version, drug_id, concentration }) =>
          ({ schema_version: 1 as const, batch_id, version, drug_id, concentration })) : resources.batches;
        return { snapshot: executionSnapshot(), resources: { ...resources, batches } };
      },
      ...(recoveryOnly && { capture_reconciliation_state: async (confirm, authorized, trace) => {
        if (!canReconnectCase() || !this.reconciliationDevice?.healthy()) throw new Error("请先在校准页复核核对专用连接。");
        await this.reconciliationDevice.captureReconciliationState(confirm, authorized, trace);
      } }),
      calibration: {
        ...(recoveryOnly && {
          reconciliationReconnectAvailable: canReconnectCase,
          checkReconnect: () => canReconnectCase() ? null : { code: ApiErrorCode.PreconditionFailed, message: "当前没有可重连的中断任务核对单。", details: null },
          reconnect: async (ctx, authorized) => {
            if (!authorized() || !canReconnectCase()) throw new Error("核对连接授权或任务状态已变化。");
            await this.reconciliationDevice?.close();
            this.reconciliationDevice = undefined;
            const field = new RuntimeFieldDevice(fieldSnapshot, writer, context);
            this.reconciliationDevice = await RuntimeSimulatedDevice.start({ writer, snapshot: fieldSnapshot, device_id: fieldSnapshot.device_id,
              service_instance_id: context.service_instance_id, reconciliationTrace: { request_id: ctx.request_id, purpose: ctx.principal.purpose } },
              PicoOwnership.acquire(fieldSnapshot.instance_id), field);
            return { device_state_version: writer.peekDevice(fieldSnapshot.device_id)!.value.device_state_version };
          },
        }),
        holePreviewHash: calibrationRecords.holePreviewHash,
        ...(device && { readCounts: () => device.readCalibrationCounts(),
          holeCaptureBasis: () => device.holeCaptureBasis(calibrationRecords.snapshot),
          captureHolePosition: () => device.captureHolePosition(calibrationRecords.snapshot) }),
        view: () => {
          const state = writer.peekDevice(config.data.simulation_device_id)!.value, r = state.resources, connected = device?.healthy() ?? false;
          const blocker = this.calibrationBlocker(state.unresolved_effects.length > 0);
          const recovered_move = device?.recoveredCalibrationMove();
          const disposition = device?.dispositionView();
          return { mode, device_id: state.device_id, device_state_version: state.device_state_version, axes: calibrationRecords.axes,
            ...(connected && device?.field?.profileVerified && { home_profiles: device.field.homeProfiles() }),
            ...(recovered_move && { recovered_move }), ...(disposition && { disposition }),
            current_z_max_steps: calibrationRecords.snapshot.resource_profiles.Z.max_position, geometry: calibrationRecords.geometry, positions: {
              X: calibrationPosition(r.X, connected), Y: calibrationPosition(r.Y, connected), Z: calibrationPosition(r.Z, connected),
              SYRINGE: { ...calibrationPosition(r.SYRINGE, connected),
                absolute_steps: connected ? device!.syringeCalibrationPosition(calibrationRecords.snapshot) : null },
            }, busy: blocker !== null, blocker };
        },
        settings: async input => {
          const catalog = labCatalog.read();
          await calibrationRecords.settings(input, catalog.layout.record, catalog.sources.rows);
          if (device?.field && calibrationRecords.snapshot.hardware_verified) device.field.snapshot = calibrationRecords.snapshot;
        },
        save: input => calibrationRecords.save(input),
        publish: async input => {
          const catalog = labCatalog.read();
          await calibrationRecords.publish(input.axis, catalog.layout.record, catalog.sources.rows);
          if (device?.field && calibrationRecords.snapshot.hardware_verified) device.field.snapshot = calibrationRecords.snapshot;
        },
        checkMove: input => device?.checkCalibration(input, calibrationRecords.snapshot) ?? (device ? null : { code: ApiErrorCode.DeviceNotReady, message: "设备未连接。", details: null }),
        hasMoveRequest: id => Boolean(device?.calibrationAttempt(id)),
        recoveredRequest: (id, original) => device?.recoveredCalibrationRequest(id, original),
        move: (input, ctx) => device!.moveCalibration(input, calibrationRecords.snapshot, { request_id: ctx.request_id, purpose: ctx.principal.purpose }),
        ...(device?.field && {
          disposition: (input, ctx, authorized) => device.disposeCalibration(input, { request_id: ctx.request_id, purpose: ctx.principal.purpose }, authorized),
          checkReconnect: () => this.journalWritable() && calibrationRecords.usable ? device.checkReconnect()
            : { code: ApiErrorCode.StorageUnavailable, message: "权威日志或校准记录当前不可用。", details: null },
          reconnect: (ctx, authorized) => device.reconnect({ request_id: ctx.request_id, purpose: ctx.principal.purpose },
            () => this.journalWritable() && calibrationRecords.usable && authorized()),
        }),
      },
      read_artifact_content: artifacts.read.bind(artifacts),
      vision_artifacts: id => writer.peekVisionArtifacts(id),
      vision_results: id => writer.peekVisionResults(id),
      vision_projects: visionProjects,
      recording_defaults: () => config.media.recording_defaults ?? createDefaultVisionRecording(),
      ...(cameraService && { cameras: cameraService }),
      reconciliation: id => writer.readReconciliation(id), list_reconciliations: scope => writer.listReconciliations(scope),
      check_reconciliation: input => writer.checkReconciliation(input), record_reconciliation: writer.recordReconciliation.bind(writer),
      occupied_task_ids: () => writer.unfinishedTaskIds(),
      reconciliation_writable: () => this.journalWritable(),
      pagination: { get page_default() { return config.limits.page_default; }, get page_max() { return config.limits.page_max; }, cursor: new RuntimeLayoutCursorCodec() },
      hasTaskUnitRegistration: task => writer.hasTaskUnitRegistration(task),
      shutdown_signal: this.shutdown.signal,
      shutdown: { check: () => this.checkShutdown(), closeAdmission: () => { this.enabled = false; } },
      ...(titration_factory ? { titration_factory } : {}),
      task_logs: new RuntimeTaskLogs({ service_instance_id: context.service_instance_id, files: context.files,
        get page_default() { return config.limits.page_default; }, get page_max() { return config.limits.page_max; },
        withLogRead: operation => writer.withLogRead(operation), archived: id => writer.archivedLogs(id), pruned: id => writer.readPrunedTask(id) !== null,
        current: () => {
          const generation = writer.activeGeneration() ?? recovery.publication.generation;
          const { durable_offset, last_durable_boundary } = writer.status();
          return { closed_ranges: generation.closed_segments, active_range: generation.active_segment,
            capture: { segment_id: generation.active_segment.segment_id, durable_offset, through_record_seq: last_durable_boundary?.record_seq ?? 0,
              through_record_hash: last_durable_boundary?.record_hash ?? GENESIS_HASH } };
        } }),
      ...factories,
      context: () => ({ device: writer.peekDevice(config.data.simulation_device_id)!,
        inventories: executionSnapshot().sources.flatMap(source => {
          const inventory = writer.peekInventory(source.source_id);
          return inventory ? [inventory] : [];
        }), facts: [] }) });
  }
  private checkShutdown(): ApiError | null {
    const { writer, configuration } = this.recovery;
    const { simulation_device_id: device_id } = configuration.config.data;
    if (!this.enabled) return { code: ApiErrorCode.PreconditionFailed, message: "服务当前不接受停机。", details: null };
    if (!this.journalWritable()) return { code: ApiErrorCode.StorageUnavailable, message: "无法核对权威停机状态。", details: null };
    const system = this.device?.port.snapshot().system;
    if (this.device && !system) return { code: ApiErrorCode.DeviceNotReady, message: "无法核对设备在途操作。", details: { device_id } };
    if (system && (system.active_id !== 0 || system.active_count !== 0 || system.active_control_id !== 0)) {
      return { code: ApiErrorCode.PreconditionFailed, message: "设备仍有在途操作。", details: {
        device_id, active_id: system.active_id, active_count: system.active_count, active_control_id: system.active_control_id,
      } };
    }
    const device = writer.peekDevice(device_id);
    const sources = writer.unsettledInventoryIds();
    if (!device || device.value.unresolved_effects.length > 0 || sources.length > 0) {
      return { code: ApiErrorCode.PreconditionFailed, message: "设备或库存仍有待核对状态。", details: { device_id, source_ids: sources } };
    }
    const pending_writes = writer.pendingWrites();
    return pending_writes === 0 ? null : { code: ApiErrorCode.PreconditionFailed, message: "仍有待结算写入。", details: { pending_writes } };
  }
  private journalWritable(): boolean {
    const state = this.recovery.writer.status();
    return this.enabled && !state.fault && !state.recovery_pending;
  }
  private calibrationBlocker(unresolved: boolean): CalibrationBlocker | null {
    const fault = this.recovery.writer.status().fault;
    if (!this.journalWritable()) return { kind: CalibrationBlockerKind.StorageUnavailable, detail: fault?.code ?? null };
    if (!this.calibrationRecords.usable) return { kind: CalibrationBlockerKind.CalibrationPublicationUncertain, detail: null };
    if (this.device) return this.device.calibrationBlocker();
    return { kind: unresolved ? CalibrationBlockerKind.UnresolvedEffects : CalibrationBlockerKind.DeviceUnavailable, detail: null };
  }
  private writable(): boolean {
    return this.journalWritable() && this.calibrationRecords.usable;
  }
  override visionSocket(): VisionSocket | undefined { return this.vision; }
  override cameras(): ServiceCameras | undefined { return this.cameraService; }
  override standardCurve(): ServiceStandardCurve | undefined {
    const cameras = this.cameraService;
    if (!cameras) return undefined;
    return new ServiceStandardCurve({
      frames: { capture: async (cameraId) => {
        const snapshot = await cameras.rawSnapshot(cameraId, ClientPurpose.Management, () => true);
        if ("error" in snapshot) throw new Error(snapshot.error.message);
        return { frame: { data: snapshot.bgr24, width: snapshot.width, height: snapshot.height, stride: snapshot.width * 3 },
          captured_at: snapshot.captured_at };
      } },
      encodeJpeg: async frame => cameras.encodeAnnotatedJpeg(frame.data, { width: frame.width, height: frame.height, fps: 0 }),
    });
  }
  private scheduleArchives() {
    const generation = this.recovery.writer.activeGeneration();
    if (generation) this.archives.schedule(generation.closed_segments);
  }
  override activate(): void {
    this.enabled = true;
    this.scheduleArchives();
    this.archives.start();
    if (!this.maintenance) this.scheduleMaintenance(this.recovery.configuration.config.persistence.maintenance_interval_ms);
  }
  override stop(): void { this.enabled = false; this.archives.stop(); this.shutdown.abort(); clearTimeout(this.maintenance); this.clock.stop(); }
  override async drain(): Promise<void> {
    try { await this.application.drain(); await this.maintaining; }
    finally {
      try { await this.archives.drain(); await this.reconciliationDevice?.close(); await this.device?.close(); }
      finally { await this.cameraService?.stop(); }
    }
  }
  override runtimeFailures() { return this.application.failures.snapshot(); }
  override diagnostics(view: DiagnosticView): StorageDiagnostic {
    return storageDiagnostics(view, this.recovery.writer, this.device?.policy);
  }
  override snapshot(): ServiceSnapshot {
    const state = this.recovery.writer.status(), healthy = !state.fault && !state.recovery_pending, writable = this.writable();
    return { schema_version: 1, runtime_identity: this.context.runtime_identity, startup_status: healthy ? StartupStatus.Ready : StartupStatus.ReadOnly,
      storage_status: healthy ? StorageStatus.Verified : StorageStatus.ReadOnly, storage_epoch: state.storage_epoch,
      device_ready: this.device?.healthy() ?? false, ...(this.mode === DeviceMode.PicoField
        ? { device_mode: this.mode, hardware_verified: !!this.device?.field } : { device_mode: this.mode, hardware_verified: false as const }),
      capabilities: { plan_preview: true, task_submit: writable, task_read: true, request_read: true, supported_actions: writable ? this.application.supportedActions : [] } };
  }
}
function calibrationPosition(resource: ResourcePhysicalState, connected: boolean) {
  return { absolute_steps: connected ? resource.position.value : null, board_steps: connected ? resource.board_position.value : null,
    reference: connected ? resource.reference.value : null, counter_source: connected ? resource.counter_source : CounterSource.Unknown };
}

export class RecoveredServiceApplicationStartup extends RuntimeApplicationStartup {
  constructor(private readonly archiveWorkerEntry?: URL, private readonly picoBench = false, private readonly field = false,
    private readonly cameraSource?: CameraSource) { super(); }
  override async start(context: RuntimeApplicationContext): Promise<RuntimeApplicationHost> {
    const archives = new RuntimeJournalArchives(context.runtime_identity, this.archiveWorkerEntry);
    const recovered = await recoverRuntimeJournal(context.files, { service_instance_id: context.service_instance_id, storage_epoch: 1, authority: context.authority, field: this.field }, archives);
    if (recovered.status === RuntimeRecoveryStatus.Ready) return this.openRecovered(context, recovered, archives);
    if (!diagnosticOnly(recovered)) throw new RuntimeApplicationStartupError(recovered);
    return new ReadOnlyApplicationHost(context, RuntimeStartupBlockReason.RuntimeValidationFailed, recovered);
  }
  private async openRecovered(context: RuntimeApplicationContext, recovered: ReadyRecovery, archives: RuntimeJournalArchives) {
    const { writer, configuration } = recovered, device_id = configuration.config.data.simulation_device_id;
    const initial = configuration.snapshot, deviceState = writer.peekDevice(device_id)!.value;
    if (this.field !== initial.hardware_verified || deviceState.mock === this.field) throw new Error("运行目录与服务模式不匹配。");
    const catalog = executionLabCatalog(recovered).read();
    const blocked = deviceState.unresolved_effects.length > 0 || writer.hasUnsettledDeviceWork();
    const profile = await this.prepareProfile(context, configuration, blocked);
    const snapshot = profile?.candidate ?? withSyringeSpeedSettings(initial, configuration.config.calibration.SYRINGE);
    const mode = this.field ? DeviceMode.PicoField : this.picoBench ? DeviceMode.PicoBench : DeviceMode.Simulated;
    const configured = fixtureSnapshot(snapshot, catalog.layout.record, catalog.sources.rows);
    const calibrations = await this.loadCalibrations(context, configured, device_id, mode, profile?.changed ?? false);
    const execution = calibrations.snapshot;
    const activateProfile = this.prepareProfileActivation(profile, execution);
    const options = { writer, device_id, service_instance_id: context.service_instance_id, snapshot: calibrations.snapshot };
    const device = blocked ? null : await this.connectDevice(context, options, configuration.config.serial.device_instance_id, profile);
    try {
      await this.activateAfterVerification(device?.field, activateProfile);
      const cameras = await startRuntimeCameras(context.files, context.runtime_identity.canonical_path,
        configuration.config.media.camera_ffmpeg_executable, this.cameraSource);
      return new RecoveredServiceApplicationHost(context, recovered, device, archives, mode, calibrations, cameras);
    } catch (cause) {
      try { await device?.close(); }
      catch (cleanup) { throw new AggregateError([cause, cleanup], "应用装配和设备会话清理均失败。"); }
      throw cause;
    }
  }
  private async activateAfterVerification(field: RuntimeFieldDevice | undefined, activate: (() => Promise<void>) | null) {
    if (!field || !activate) return;
    if (field.profileVerified) await activate();
    else field.activateVerifiedProfile = activate;
  }
  private async prepareProfile(context: RuntimeApplicationContext, { snapshot, config }: ReadyRecovery["configuration"], blocked: boolean) {
    if (!snapshot.hardware_verified) return null;
    const store = new RuntimeFieldProfile(context.files, snapshot), candidate = withSyringeSpeedSettings(configuredFieldSnapshot(snapshot, config), config.calibration.SYRINGE);
    const { revision, lowerRevision } = await store.pending(candidate);
    if (blocked && revision !== null) throw new FieldProfileError("请先处理未完任务、库存占用或未决设备影响，再启用新现场配置。");
    return { candidate, lowerRevision, changed: candidate !== snapshot || revision !== null,
      activate: async (execution: typeof snapshot) => { if (revision !== null) await store.activate(revision, candidate, execution); } };
  }
  private prepareProfileActivation(profile: Awaited<ReturnType<RecoveredServiceApplicationStartup["prepareProfile"]>>,
    execution: RuntimeSimulatedDeviceOptions["snapshot"]) {
    if (!profile || !execution.hardware_verified) return null;
    if (profile.changed) verifyFieldProfile(execution);
    return () => profile.activate(execution);
  }
  private async loadCalibrations(context: RuntimeApplicationContext, snapshot: RuntimeSimulatedDeviceOptions["snapshot"], deviceId: string,
    mode: DeviceMode, profileChanged: boolean) {
    try { return await RuntimeCalibrationRecords.load(context.files, snapshot, deviceId, mode); }
    catch (cause) {
      if (profileChanged && cause instanceof RangeError) throw new FieldProfileError(cause.message);
      throw cause;
    }
  }
  private connectDevice(context: RuntimeApplicationContext, options: RuntimeSimulatedDeviceOptions, instance: string | null, profile: Awaited<ReturnType<RecoveredServiceApplicationStartup["prepareProfile"]>>) {
    if (context.onRuntimeFailure) options = { ...options, onRuntimeFailure: context.onRuntimeFailure };
    const { snapshot, writer, device_id } = options;
    if (!snapshot.hardware_verified) return this.picoBench ? RuntimeSimulatedDevice.startBench(options, instance) : RuntimeSimulatedDevice.start(options);
    if (instance !== snapshot.instance_id || device_id !== snapshot.device_id) throw new Error("现场运行目录与绑定设备不符。");
    const field = new RuntimeFieldDevice(snapshot, writer, context, profile?.changed, profile?.lowerRevision);
    return RuntimeSimulatedDevice.start(options, PicoOwnership.acquire(snapshot.instance_id), field);
  }
}
