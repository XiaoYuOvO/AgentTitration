import { ClientPurpose } from "../../../contracts/src/common.js";
import type { DispositionInput, FieldDispositionView } from "../../../contracts/src/calibration-disposition.js";
import { CalibrationAxis, fitCalibration } from "../../../contracts/src/calibration-fit.js";
import { CounterSource } from "../../../contracts/src/device-results.js";
import { CalibrationBlockerKind, CalibrationOperation, type CalibrationSave, type CalibrationSettings, type CalibrationMove, type CalibrationPublish, type CalibrationMoveReceipt,
  type CalibrationReconnect, type CalibrationReconnectReceipt,
  type WorkbenchCalibrationView } from "../../../contracts/src/workbench-calibration.js";
import { ApiErrorCode, RequestStatus, type ApiError, type Principal, type RequestContext, type JsonValue, type RequestRecord } from "../../../contracts/src/runtime.js";
import { AdmissionStatus, type AdmissionResult, type SerialCoordinator } from "../ports/admission.js";
import { QueryStatus, ServiceCapability } from "../../../contracts/src/service-requests.js";
import type { ServiceApplicationOptions } from "./service-application.js";
import type { HoleCaptureInput } from "../../../contracts/src/hole-registration.js";
import type { HoleCapture } from "../../../contracts/src/layout-fixtures.js";
import { holeInLayout, pulsesToMm } from "../domain/hole-registration.js";

export interface CalibrationPort {
  view(): WorkbenchCalibrationView;
  readCounts?(): Promise<CalibrationBoardCounts>;
  holePreviewHash?(content: object): string;
  holeCaptureBasis?(): Pick<HoleCapture, "device_id" | "generation" | "reference" | "xy_calibration">;
  captureHolePosition?(): Promise<Pick<HoleCapture, "device_id" | "generation" | "reference" | "xy_calibration" | "steps">>;
  settings(input: CalibrationSettings): Promise<void>;
  save(input: CalibrationSave): Promise<void>;
  publish(input: CalibrationPublish): Promise<void>;
  checkMove(input: CalibrationMove): ApiError | null;
  hasMoveRequest?(requestId: string): boolean;
  recoveredRequest?(requestId: string, original: RequestRecord | undefined): RequestRecord | undefined;
  move(input: CalibrationMove, ctx: RequestContext): Promise<CalibrationMoveReceipt>;
  disposition?(input: DispositionInput, ctx: RequestContext, authorized: () => boolean): Promise<FieldDispositionView>;
  reconciliationReconnectAvailable?(): boolean;
  checkReconnect?(): ApiError | null;
  reconnect?(ctx: RequestContext, authorized: () => boolean): Promise<CalibrationReconnectReceipt>;
}
export type CalibrationBoardCounts = Record<CalibrationAxis, number> & { xRight: number };
export class CalibrationMoveRejected extends Error {
  constructor(cause: Error) { super(cause.message, { cause }); this.name = "CalibrationMoveRejected"; }
}
export class CalibrationPartialMove extends Error {
  constructor(cause: unknown, readonly completed_operations: string[]) {
    super(cause instanceof Error ? cause.message : "点动已发生部分效果。", { cause });
  }
}
const failure = (code: ApiErrorCode, message: string): ApiError => ({ code, message, details: null });
export class ServiceCalibration {
  private moving = false;
  constructor(private readonly options: ServiceApplicationOptions, private readonly serial: SerialCoordinator, private readonly occupied: () => boolean) {}
  readDisposition(principal: Principal) {
    const denied = this.options.authorize(principal, ServiceCapability.TaskRead);
    return denied ? { status: QueryStatus.Rejected as const, error: denied }
      : { status: QueryStatus.Ok as const, data: this.options.calibration?.view().disposition ?? null };
  }
  read(principal: Principal) {
    const denied = this.options.authorize(principal,ServiceCapability.ConfigManage);
    const port = this.options.calibration;
    if (denied || !port) return { status: QueryStatus.Rejected as const, error: denied ?? failure(ApiErrorCode.DeviceNotReady,"当前实例未配置校准服务。") };
    const view = port.view();
    const kind = this.moving ? CalibrationBlockerKind.CalibrationInProgress : this.occupied() ? CalibrationBlockerKind.TaskOccupied : null;
    const blocker = view.blocker?.detail || kind === null ? view.blocker ?? null : { kind, detail: null };
    const can_reconnect = !this.moving && (kind === null || !!port.reconciliationReconnectAvailable?.()) && !!port.reconnect && port.checkReconnect?.() === null;
    return { status: QueryStatus.Ok as const, data: { ...view, busy: view.busy || kind !== null, blocker, can_reconnect } };
  }
  readBoard(principal: Principal) {
    return this.serial.run(async () => {
      const view = this.read(principal);
      if (view.status !== QueryStatus.Ok) return view;
      const port = this.options.calibration!;
      if (view.data.busy || !port.readCounts) {
        return this.withBoardError(view, view.data.blocker?.detail ?? view.data.blocker?.kind ?? "设备当前无法读取板端计数。");
      }
      try {
        const counts = await port.readCounts();
        const current = this.read(principal);
        if (current.status !== QueryStatus.Ok) return current;
        const positions = { ...current.data.positions };
        for (const axis of Object.values(CalibrationAxis)) {
          positions[axis] = { ...positions[axis], board_steps: counts[axis], counter_source: CounterSource.Command };
        }
        return { ...current, data: { ...current.data, positions, x_right_board_steps: counts.xRight } };
      } catch (error) {
        const current = this.read(principal);
        return current.status === QueryStatus.Ok ? this.withBoardError(current, (error as Error).message) : current;
      }
    });
  }
  private withBoardError(view: Extract<ReturnType<ServiceCalibration["read"]>, { status: QueryStatus.Ok }>, message: string) {
    const positions = { ...view.data.positions };
    for (const axis of Object.values(CalibrationAxis)) {
      positions[axis] = { absolute_steps: null, board_steps: null, reference: null, counter_source: CounterSource.Unknown };
    }
    return { ...view, data: { ...view.data, positions, position_read_error: message } };
  }
  captureHole(ctx: RequestContext, input: HoleCaptureInput) {
    return this.write(ctx, CalibrationOperation.HoleCapture, input, port => {
      const layout = this.options.catalog?.().layout.record;
      if (!layout || layout.version !== input.expected_layout_version || !holeInLayout(layout, input.hole))
        return failure(ApiErrorCode.PreconditionFailed, "布局版本或所选孔已变化。");
      return this.idle(port, this.moving) ?? (port.captureHolePosition ? null
        : failure(ApiErrorCode.DeviceNotReady, "设备暂不支持孔心采集。"));
    }, async port => {
      const position = await port.captureHolePosition!();
      const { X, Y } = port.view().axes;
      return { ...position, x_revision: X.published_revision, y_revision: Y.published_revision, hole: input.hole, request_id: ctx.request_id,
        layout_version: input.expected_layout_version, mm: pulsesToMm(this.options.resources().snapshot, position.steps) };
    });
  }
  save(ctx: RequestContext, input: CalibrationSave) {
    return this.write(ctx, CalibrationOperation.Save, input, port => {
      try { fitCalibration(input.axis,input.pairs); } catch (error) { return failure(ApiErrorCode.InvalidRequest,(error as Error).message); }
      return this.revision(port,input);
    }, async port => { await port.save(input); return port.view().axes[input.axis]; });
  }
  settings(ctx: RequestContext, input: CalibrationSettings) {
    const requestedDuringMotion = this.moving;
    return this.write(ctx, CalibrationOperation.Settings, input, port => this.idle(port, requestedDuringMotion)
      ?? (port.view().geometry.revision === input.expected_revision ? null : failure(ApiErrorCode.PreconditionFailed, "Z 几何版本已变化，请刷新。")),
    async port => { await port.settings(input); return port.view().geometry; });
  }
  publish(ctx: RequestContext, input: CalibrationPublish) {
    const requestedDuringMotion = this.moving;
    return this.write(ctx, CalibrationOperation.Publish, input, port => {
      const record = port.view().axes[input.axis];
      return this.idle(port, requestedDuringMotion) ?? this.revision(port,input) ?? (record.saved_revision === record.published_revision
        ? failure(ApiErrorCode.PreconditionFailed,"没有待发布的校准版本。") : null);
    }, async port => { await port.publish(input); return port.view().axes[input.axis]; });
  }
  move(ctx: RequestContext, input: CalibrationMove) {
    const requestedDuringMotion = this.moving;
    return this.write(ctx, CalibrationOperation.Move, input, port => (port.hasMoveRequest?.(ctx.request_id)
      ? failure(ApiErrorCode.PreconditionFailed, "此编号已发令，请按原编号查询结果。") : null) ?? this.idle(port, requestedDuringMotion)
      ?? (port.view().device_state_version !== input.expected_device_state_version ? failure(ApiErrorCode.PreconditionFailed,"设备状态版本已改变，请刷新。") : port.checkMove(input)),
    async port => {
      this.moving = true;
      try { return await port.move(input,ctx); } finally { this.moving = false; }
    });
  }
  disposition(ctx: RequestContext, input: DispositionInput) {
    const authorized = () => ctx.principal.purpose === ClientPurpose.Management && this.options.validateCurrentIdentity(ctx.principal) === null;
    return this.write(ctx, CalibrationOperation.Disposition, input, port => {
      if (!authorized()) return failure(ApiErrorCode.PermissionDenied, "仅现场管理端可提交校准处置。");
      if (!port.disposition || this.moving || this.occupied()) return failure(ApiErrorCode.ExperimentBusy, "设备当前不能处置校准请求。");
      return port.view().device_state_version === input.expected_device_state_version ? null : failure(ApiErrorCode.PreconditionFailed, "设备状态版本已改变，请刷新。");
    }, port => port.disposition!(input, ctx, authorized));
  }
  reconnect(ctx: RequestContext, input: CalibrationReconnect) {
    const requestedDuringMotion = this.moving;
    const authorized = () => this.options.authorize(ctx.principal, ServiceCapability.ConfigManage) === null;
    return this.write(ctx, CalibrationOperation.Reconnect, input, port => {
      if (requestedDuringMotion || this.moving || (this.occupied() && !port.reconciliationReconnectAvailable?.())) return failure(ApiErrorCode.ExperimentBusy, "任务或校准操作仍在进行。");
      if (!port.reconnect || !port.checkReconnect) return failure(ApiErrorCode.DeviceNotReady, "当前设备不支持现场连接复核。");
      if (port.view().device_state_version !== input.expected_device_state_version) return failure(ApiErrorCode.PreconditionFailed, "设备状态版本已改变，请刷新。");
      return port.checkReconnect();
    }, port => port.reconnect!(ctx, authorized));
  }
  private revision(port: CalibrationPort, input: CalibrationPublish) {
    return port.view().axes[input.axis].saved_revision === input.expected_revision ? null : failure(ApiErrorCode.PreconditionFailed,"校准版本已改变，请刷新。");
  }
  private idle(port: CalibrationPort, requestedDuringMotion: boolean) {
    return requestedDuringMotion || this.occupied() || port.view().busy ? failure(ApiErrorCode.ExperimentBusy,"任务、在途操作或未决设备影响占用当前设备。") : null;
  }
  private write<T extends JsonValue>(context: RequestContext, operation: CalibrationOperation, input: JsonValue,
    check: (port: CalibrationPort) => ApiError | null, run: (port: CalibrationPort) => Promise<T>): Promise<AdmissionResult<T>> {
    const port = this.options.calibration;
    if (!port) return Promise.resolve({ status: AdmissionStatus.Rejected, request_registered: false, error: failure(ApiErrorCode.DeviceNotReady,"当前实例未配置校准服务。") });
    return this.serial.run(() => this.options.admission.admit<T>({ context, operation, canonical_content: input, control_priority: false }, {
      validateCurrentIdentity: principal => this.options.authorize(principal, ServiceCapability.ConfigManage),
      check: () => operation === CalibrationOperation.Reconnect || operation === CalibrationOperation.Disposition || this.options.storage().writable
        ? check(port) : failure(ApiErrorCode.StorageUnavailable,"设备或存储不可写。"),
      execute: async () => {
        try { return { status: RequestStatus.Succeeded, task_id: null, result: await run(port), error: null }; }
        catch (e) {
          const move = operation === CalibrationOperation.Move;
          const uncertain = move && !(e instanceof CalibrationMoveRejected);
          return { status: uncertain ? RequestStatus.Unknown : RequestStatus.Failed, task_id: null, result: null,
            error: { code: move ? ApiErrorCode.DeviceNotReady : ApiErrorCode.PreconditionFailed, message: e instanceof Error ? e.message : "校准操作未完成。",
              details: e instanceof CalibrationPartialMove ? { completed_operations: e.completed_operations, executed_steps: null } : null } };
        }
      },
    }));
  }
}
