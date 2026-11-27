import type { Layout } from "../../../contracts/src/layout.js";
import { ClientPurpose } from "../../../contracts/src/common.js";
import { ApiErrorCode, RequestStatus, type Principal, type RequestContext } from "../../../contracts/src/runtime.js";
import { QueryStatus, ServiceCapability, type QueryResult } from "../../../contracts/src/service-requests.js";
import { HoleCaptureSchema } from "../../../contracts/src/layout-fixtures.js";
import { CalibrationOperation } from "../../../contracts/src/workbench-calibration.js";
import { LabDataSchemaName } from "../../../contracts/src/lab-data.js";
import { createValidator } from "../../../contracts/src/validation.js";
import type { LabChangesInput } from "../../../contracts/src/lab-data-changes.js";
import type { HolePlan, HolePlanConfirm, HolePlanInput } from "../../../contracts/src/hole-registration.js";
import type { SerialCoordinator } from "../ports/admission.js";
import { holeInLayout, holeLabel, planHoleRegistration } from "../domain/hole-registration.js";
import { evaluateLabChanges } from "./service-lab-changes-preview.js";
import type { ServiceLabChanges } from "./service-lab-changes.js";
import type { ServiceApplicationOptions } from "./service-application.js";
import type { ServiceCalibration } from "./service-calibration.js";

const validateCapture = createValidator(HoleCaptureSchema);
const error = (code: ApiErrorCode, message: string) => ({ status: QueryStatus.Rejected as const, error: { code, message, details: null } });
const audit = { reason: "登记实测孔心", authorization_source: "DSH 校准页确认" };

export class ServiceHoleRegistration {
  constructor(private readonly options: ServiceApplicationOptions, private readonly serial: SerialCoordinator,
    private readonly calibration: ServiceCalibration, private readonly edits: ServiceLabChanges) {}

  preview(principal: Principal, input: HolePlanInput): Promise<QueryResult<HolePlan>> {
    return this.serial.run(() => {
      const planned = this.prepare(principal, input);
      if (planned.status !== QueryStatus.Ok) return planned;
      const { layout, edit, preview } = planned.data;
      if (!preview.can_save) return { status: QueryStatus.Ok, data: preview };
      const checked = evaluateLabChanges(this.options, edit, undefined, layout);
      return checked.status === QueryStatus.Ok ? { status: QueryStatus.Ok, data: preview } : checked;
    });
  }

  commit(ctx: RequestContext, input: HolePlanConfirm) {
    return this.edits.commitHoleRegistration(ctx, input, () => {
      const planned = this.prepare(ctx.principal, input);
      if (planned.status !== QueryStatus.Ok) return planned;
      if (planned.data.preview.preview_hash !== input.preview_hash) return error(ApiErrorCode.PreconditionFailed, "预览依据已变化，请重新预览。");
      if (!planned.data.preview.can_save) {
        const { issues } = planned.data.preview;
        return { status: QueryStatus.Rejected, error: { code: ApiErrorCode.PreconditionFailed,
          message: issues[0]?.message ?? "请采集孔心并核对已登记工作位的设备行程。", details: { issues } } };
      }
      return evaluateLabChanges(this.options, planned.data.edit, undefined, planned.data.layout);
    });
  }

  private prepare(principal: Principal, input: HolePlanInput): QueryResult<{ layout: Layout; edit: LabChangesInput; preview: HolePlan }> {
    const denied = this.options.authorize(principal, ServiceCapability.DataEdit);
    if (denied) return { status: QueryStatus.Rejected, error: denied };
    const readiness = this.calibration.read(principal);
    if (readiness.status !== QueryStatus.Ok) return readiness;
    if (input.captures.length && readiness.data.busy) return error(ApiErrorCode.ExperimentBusy, readiness.data.blocker?.detail ?? "设备当前处于占用状态。");
    const catalog = this.options.catalog?.(), current = catalog?.layout.record;
    if (!catalog || !current || input.expected_layout_version !== current.version)
      return error(ApiErrorCode.PreconditionFailed, "布局版本已变化，请重新载入。");
    try {
      const samples = this.samples(input);
      if (samples.some(p => !holeInLayout(current, p.hole))) throw new Error("所选孔已超出当前阵列。");
      const snapshot = this.options.resources().snapshot;
      const planned = planHoleRegistration(current, snapshot, samples, catalog.sources.rows, catalog.layout.required_waste_ids, input.tolerances);
      const hash = this.options.calibration?.holePreviewHash;
      if (!hash) throw new Error("设备暂不支持孔心预览。");
      const preview_hash = hash([snapshot.content_hash, planned]);
      return { status: QueryStatus.Ok, data: { layout: planned.layout, preview: { ...planned.preview, preview_hash }, edit: { ...audit, changes: [{
        section: LabDataSchemaName.Layout, id: current.layout_id, expected_layout_version: current.version, value: planned.layout,
      }] } } };
    } catch (cause) {
      return error(ApiErrorCode.PreconditionFailed, (cause as Error).message);
    }
  }

  private samples(input: HolePlanInput) {
    if (!input.captures.length) return [];
    const port = this.options.calibration;
    const basis = port?.holeCaptureBasis?.();
    if (!port || !basis) throw new Error("设备无法复核孔心采集依据。");
    const { X, Y } = port.view().axes;
    const samples = input.captures.map(id => {
      const request = this.options.admission.get(ClientPurpose.Management, id);
      if (request?.operation !== CalibrationOperation.HoleCapture || request.status !== RequestStatus.Succeeded)
        throw new Error("采集记录已失效，请重新采集。");
      const checked = validateCapture(request.result);
      if (!checked.valid) throw new Error("孔心采集记录无效。");
      const p = checked.value;
      if (p.layout_version !== input.expected_layout_version || p.device_id !== basis.device_id || p.generation !== basis.generation
        || p.x_revision !== X.published_revision || p.y_revision !== Y.published_revision
        || p.reference !== basis.reference || p.xy_calibration !== basis.xy_calibration)
        throw new Error("设备、归零、标定或布局已变化，请重新采集。");
      return p;
    });
    if (samples.some(p => p.hole.fixture !== samples[0]!.hole.fixture) || new Set(samples.map(p => holeLabel(p.hole))).size !== samples.length)
      throw new Error("请选择同一阵列中不同的孔。");
    return samples;
  }
}
