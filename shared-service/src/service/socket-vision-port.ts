import { Type } from "@sinclair/typebox";
import { VisionArtifactReportSchema, type VisionArtifactReport } from "../../../contracts/src/vision-artifact.js";
import { VisionResultReportSchema, type VisionResultReport } from "../../../contracts/src/vision-result.js";
import { VisionBindingSchema } from "../../../contracts/src/vision-session.js";
import type { VisionBinding, VisionReady } from "../../../contracts/src/vision-session.js";
import { createValidator, type ValidationResult } from "../../../contracts/src/validation.js";
import { Uuid } from "../../../contracts/src/common.js";
import { TitrationSegmentRequestSchema } from "../../../contracts/src/titration-segment.js";
import type { AppliedSegmentSpeed, SavedTitrationSegment, TitrationSegmentRequest } from "../../../contracts/src/titration-segment.js";
import { NativeOperation } from "../../../contracts/src/device.js";
import { FinalReviewOutcome } from "../../../contracts/src/titration-lifecycle-commit.js";
import { VisionCompletionReason, VisionCompletedNoticeSchema, VisionRunControlKind, VisionRunNoticeSchema, VisionUnavailableNoticeSchema } from "../../../contracts/src/vision-run-control.js";
import type { VisionRunNotice } from "../../../contracts/src/vision-run-control.js";
import type { RefillClientNotice, SegmentCompletedNotice, TitrationRunBrake, TitrationRunVision, TitrationRunWindow } from "../application/tasks/titration/titration-run-driver.js";
import { TitrationRefillEventKind } from "../application/tasks/titration/titration-dose-driver.js";
import { sameVisionScope } from "../domain/vision-binding.js";
import { VisionConnectionState } from "../ports/vision.js";
import type { VisionConnection, VisionPort, VisionProjectDelivery } from "../ports/vision.js";
import { VisionSocketEvent } from "./vision-socket.js";
import type { VisionSocket, VisionSocketPeer, VisionSocketRequest } from "./vision-socket.js";
import type { ExternalVisionProcess } from "./external-vision-process.js";

export enum VisionSocketOperation { Artifact = "vision_artifact", Result = "vision_result", Ready = "vision_ready", Segment = "titration_segment", Brake = "brake_segment", Stop = "stop_titration_run", NeedsMore = "vision_needs_more" }
const { vision_session_id, plan_revision, vision_project_id, vision_project_version, project_hash } = VisionBindingSchema.properties;
const resultPayload = createValidator(VisionResultReportSchema);
const artifactPayload = createValidator(VisionArtifactReportSchema);
type RecordReport<T, R> = (binding: VisionBinding, request_id: string, report: T, current: () => boolean) => Promise<R | undefined>;
type ReportWriters = Readonly<{ result: RecordReport<VisionResultReport, { event_id: string; progress_seq: number }>;
  artifact: RecordReport<VisionArtifactReport, { event_id: string; artifact_id: string }> }>;
const readyPayload = createValidator(Type.Object({ vision_session_id, plan_revision, vision_project_id, vision_project_version, project_hash,
  camera_device_key: Type.Optional(Type.Union([Type.String(), Type.Null()])), camera_ready: Type.Boolean(), model_ready: Type.Boolean() }, { additionalProperties: false }));
const { dose_epoch, logical_operation_id, volume_ml, target_flow_ml_min } = TitrationSegmentRequestSchema.properties;
const segmentPayload = createValidator(Type.Object({ vision_session_id, plan_revision, dose_epoch, logical_operation_id, volume_ml, target_flow_ml_min }, { additionalProperties: false }));
const brakePayload = createValidator(Type.Object({ vision_session_id, plan_revision, dose_epoch, target_request_id: Uuid }, { additionalProperties: false }));
const stopPayload = createValidator(Type.Object({ vision_session_id, plan_revision, logical_operation_id,
  dose_epoch: Type.Union([dose_epoch, Type.Null()]), target_request_id: Type.Union([Uuid, Type.Null()]) }, { additionalProperties: false }));
const notices = Object.freeze({
  [VisionRunControlKind.Completed]: createValidator(Type.Omit(VisionCompletedNoticeSchema, ["request_id", "kind"])),
  [VisionRunControlKind.Unavailable]: createValidator(Type.Omit(VisionUnavailableNoticeSchema, ["request_id", "kind"])),
});
const noticeScope = createValidator(Type.Object({ vision_session_id, plan_revision }, { additionalProperties: true }));
const validateNotice = createValidator(VisionRunNoticeSchema);
const reviewFields = { vision_session_id, plan_revision, final_review_id: Uuid };
const reviewHandlers = Object.freeze({
  [VisionRunControlKind.Completed]: { outcome: FinalReviewOutcome.Completed,
    validate: createValidator(Type.Object({ ...reviewFields, reason: Type.Literal(VisionCompletionReason.AllEndpointsCompleted) }, { additionalProperties: false })) },
  [VisionSocketOperation.NeedsMore]: { outcome: FinalReviewOutcome.NeedsMore,
    validate: createValidator(Type.Object(reviewFields, { additionalProperties: false })) },
} as const);
type ReviewInput = Parameters<TitrationRunVision["review"]>[0];

function matchReady(binding: VisionBinding, request: VisionSocketRequest, expectedCamera?: string): VisionReady | undefined {
  if (request.operation !== VisionSocketOperation.Ready) return undefined;
  const parsed = readyPayload(request.payload);
  if (!parsed.valid) return undefined;
  const ready = parsed.value;
  if (ready.vision_session_id !== binding.vision_session_id || ready.plan_revision !== binding.plan_revision
    || ready.vision_project_id !== binding.vision_project_id || ready.vision_project_version !== binding.vision_project_version
    || ready.project_hash !== binding.project_hash) return undefined;
  if (ready.camera_ready && expectedCamera !== undefined && expectedCamera !== ready.camera_device_key) return undefined;
  return { binding, camera_ready: ready.camera_ready, model_ready: ready.model_ready };
}

function matchDose(window: TitrationRunWindow, request: VisionSocketRequest) {
  if (request.operation !== VisionSocketOperation.Segment) return undefined;
  const parsed = segmentPayload(request.payload);
  if (!parsed.valid) return undefined;
  const input = parsed.value;
  if (input.vision_session_id !== window.binding.vision_session_id || input.plan_revision !== window.binding.plan_revision || input.dose_epoch !== window.dose_epoch) return undefined;
  return {
    request_id: request.request_id, logical_operation_id: input.logical_operation_id, volume_ml: input.volume_ml,
    ...(input.target_flow_ml_min !== undefined ? { target_flow_ml_min: input.target_flow_ml_min } : {}),
  };
}

function matchReview(binding: VisionBinding, review: ReviewInput, request: VisionSocketRequest) {
  const operation = request.operation;
  if (operation !== VisionRunControlKind.Completed && operation !== VisionSocketOperation.NeedsMore) return undefined;
  const handler = reviewHandlers[operation], parsed = handler.validate(request.payload);
  if (!parsed.valid) return undefined;
  const input = parsed.value;
  if (input.vision_session_id !== binding.vision_session_id || input.plan_revision !== binding.plan_revision || input.final_review_id !== review.final_review_id) return undefined;
  return { final_review_id: review.final_review_id, outcome: handler.outcome };
}

function matchNotice(binding: VisionBinding, request: VisionSocketRequest): VisionRunNotice | undefined {
  const kind = request.operation;
  if (kind !== VisionRunControlKind.Completed && kind !== VisionRunControlKind.Unavailable) return;
  const scoped = noticeScope(request.payload);
  if (!scoped.valid || scoped.value.vision_session_id !== binding.vision_session_id || scoped.value.plan_revision !== binding.plan_revision) return;
  const { vision_session_id: _session, plan_revision: _revision, ...data } = scoped.value;
  if (!notices[kind](data).valid) return;
  const result = validateNotice({ ...data, kind, request_id: request.request_id });
  if (result.valid) return result.value;
}

function brakeSteps(segment: SavedTitrationSegment) {
  const before = segment.reserve.commit.changes[0].replacement.value;
  const after = segment.settle?.commit.changes[0].replacement.value;
  const command = before.inflight_unit?.command;
  const action_id = segment.reserve.commit.payload.request.action_id;
  const baseline = before.budgets.find(entry => entry.action_id === action_id);
  const current = after?.budgets.find(entry => entry.action_id === action_id);
  if (!after || !baseline || !current || command?.operation !== NativeOperation.PumpMove) return;
  const count = Number(BigInt(current.used_steps) - BigInt(baseline.used_steps));
  return { confirmed_steps: count * Math.sign(command.params.delta_steps), progress_seq: after.progress_seq };
}

class VisionBrakeWatch implements TitrationRunBrake {
  private readonly abort = new AbortController();
  private readonly unwatch: () => void;
  private readonly requests = new Map<VisionSocketOperation.Brake | VisionSocketOperation.Stop, string>();
  readonly control = { signal: this.abort.signal, registered: (speed: AppliedSegmentSpeed) => this.publishSegmentRegistered(speed) };

  constructor(private readonly peer: VisionSocketPeer, private readonly binding: VisionBinding,
    private readonly target: TitrationSegmentRequest, release: AbortSignal, private readonly owner: Occupant) {
    const unsubscribe = peer.watch(request => this.tryHandleBrakeRequest(request));
    this.unwatch = () => {
      unsubscribe();
      release.removeEventListener("abort", this.unwatch);
    };
    release.addEventListener("abort", this.unwatch, { once: true });
  }

  private publishSegmentRegistered(speed: AppliedSegmentSpeed): void {
    const { request_id, logical_operation_id, dose_epoch } = this.target;
    this.peer.publish(VisionSocketEvent.SegmentRegistered, { binding: this.binding, request_id, logical_operation_id, dose_epoch, ...speed });
  }

  private tryHandleBrakeRequest(request: VisionSocketRequest): boolean {
    if ((request.operation !== VisionSocketOperation.Brake && request.operation !== VisionSocketOperation.Stop) || request.request_id === this.target.request_id) return false;
    const stopped = request.operation === VisionSocketOperation.Stop;
    const parsed = stopped ? stopPayload(request.payload) : brakePayload(request.payload);
    if (!parsed.valid) return false;
    const scope = parsed.value;
    if (scope.vision_session_id !== this.target.vision_session_id || scope.plan_revision !== this.target.plan_revision
      || scope.dose_epoch !== this.target.dose_epoch || scope.target_request_id?.toLowerCase() !== this.target.request_id) return false;
    if (stopped && (!("logical_operation_id" in scope) || scope.logical_operation_id !== this.target.logical_operation_id)) return false;
    const existing = this.requests.get(request.operation);
    if (existing !== undefined) return existing === request.request_id;
    if ([...this.requests.values()].includes(request.request_id)) return false;
    this.requests.set(request.operation, request.request_id);
    if (stopped) this.owner.closedOperations.add(this.target.logical_operation_id);
    this.abort.abort();
    return true;
  }

  finish(segment: SavedTitrationSegment | null): void {
    this.unwatch();
    if (this.owner.active === this) this.owner.active = null;
    if (!this.requests.size) return;
    const { request_id: target_request_id, dose_epoch, logical_operation_id } = this.target;
    const steps = segment?.settle && brakeSteps(segment);
    for (const request_id of this.requests.values()) {
      if (!steps || !segment?.settle) this.peer.fail(request_id, true);
      else this.peer.publish(VisionSocketEvent.BrakeCompleted, { request_id, target_request_id, dose_epoch, logical_operation_id,
        event_id: segment.settle.receipt.event_id, ...steps });
    }
  }
}

type Occupant = {
  binding: VisionBinding; control: AbortController; connection_loss: AbortSignal;
  closedOperations: Set<string>; active: VisionBrakeWatch | null;
};

export class SocketVisionPort implements VisionPort, TitrationRunVision {
  private occupant: Occupant | null = null;

  constructor(private readonly socket: VisionSocket, private readonly prepareDirectory: (binding: VisionBinding) => Promise<string>,
    private readonly process?: ExternalVisionProcess, private readonly reports?: ReportWriters, private readonly launchInMock = false) {}

  connections(): readonly VisionConnection[] {
    const connection_id = this.socket.peer()?.stream_id;
    if (!connection_id) return [];
    const binding = this.occupant?.binding;
    return binding?.connection_id === connection_id ? [{ connection_id, state: VisionConnectionState.Occupied, binding_id: binding.binding_id }]
      : [{ connection_id, state: VisionConnectionState.Available, binding_id: null }];
  }

  async availableForPlan(mock: boolean): Promise<boolean> {
    const connections = this.connections();
    if (connections.length) return connections.some(connection => connection.state === VisionConnectionState.Available);
    return (!mock || this.launchInMock) && !!(await this.process?.available());
  }

  async waitForConnection(signal: AbortSignal, mock: boolean): Promise<string> {
    signal.throwIfAborted();
    const existing = this.socket.peer();
    if (existing) {
      if (this.connections().some(connection => connection.state === VisionConnectionState.Occupied)) throw new Error("Vision connection occupied.");
      return existing.stream_id;
    }
    const launch = !mock || this.launchInMock ? this.process?.start() : undefined;
    const waiting = new AbortController();
    try {
      const peer = this.socket.waitForPeer(AbortSignal.any([signal, waiting.signal]));
      return (await (launch ? Promise.race([peer, launch]) : peer)).stream_id;
    } finally {
      waiting.abort();
    }
  }

  async deliver(delivery: VisionProjectDelivery, signal: AbortSignal): Promise<VisionReady> {
    signal.throwIfAborted();
    const peer = this.socket.peer(), { binding } = delivery;
    if (peer === null || peer.stream_id !== binding.connection_id || this.occupant !== null) throw new Error("Vision binding unavailable.");
    const control = new AbortController();
    this.occupant = { binding, control, connection_loss: peer.connection_loss, closedOperations: new Set(), active: null };
    try {
      const active = AbortSignal.any([signal, control.signal, peer.connection_loss]);
      const artifact_directory = await this.prepareDirectory(binding);
      active.throwIfAborted();
      const ready = await peer.exchange(VisionSocketEvent.Context, { ...delivery, artifact_directory }, request => matchReady(binding, request, delivery.camera_device_key), active);
      if (this.reports) {
        this.watchReport(peer, binding, control.signal, VisionSocketOperation.Result, VisionSocketEvent.ResultRecorded, resultPayload, this.reports.result);
        this.watchReport(peer, binding, control.signal, VisionSocketOperation.Artifact, VisionSocketEvent.ArtifactRecorded, artifactPayload, this.reports.artifact);
      }
      return ready;
    } catch (cause) {
      this.release(binding);
      throw cause;
    }
  }

  private watchReport<T, R extends object>(peer: VisionSocketPeer, binding: VisionBinding, release: AbortSignal,
    operation: VisionSocketOperation, event: VisionSocketEvent, validate: (input: unknown) => ValidationResult<T>, record: RecordReport<T, R>) {
    const current = () => !release.aborted && this.socket.peer() === peer;
    let busy = false;
    const stop = peer.watch(request => {
      if (request.operation !== operation || busy) return false;
      const report = validate(request.payload);
      if (!report.valid) return false;
      busy = true;
      void record(binding, request.request_id, report.value, current).then(receipt => {
        if (receipt) peer.publish(event, { request_id: request.request_id, ...receipt });
        else peer.fail(request.request_id, false);
      }, () => peer.fail(request.request_id, false)).finally(() => { busy = false; });
      return true;
    });
    release.addEventListener("abort", stop, { once: true });
  }

  notifySegmentCompleted(notice: SegmentCompletedNotice): void {
    const peer = this.socket.peer(), occupant = this.occupant;
    if (!peer || !occupant || peer.stream_id !== notice.binding.connection_id || !sameVisionScope(occupant.binding, notice.binding)) return;
    peer.publish(VisionSocketEvent.SegmentCompleted, notice);
  }

  notifyRefill(notice: RefillClientNotice): void {
    const peer = this.socket.peer(), occupant = this.occupant;
    if (!peer || !occupant || peer.stream_id !== notice.binding.connection_id || !sameVisionScope(occupant.binding, notice.binding)) return;
    const { kind, ...payload } = notice;
    const event = kind === TitrationRefillEventKind.Started ? VisionSocketEvent.RefillStarted
      : kind === TitrationRefillEventKind.Progress ? VisionSocketEvent.RefillProgress : VisionSocketEvent.RefillCompleted;
    peer.publish(event, payload);
  }

  nextDose(window: TitrationRunWindow, signal: AbortSignal, emitEvent = true): ReturnType<TitrationRunVision["nextDose"]> {
    const peer = this.socket.peer(), occupant = this.occupant, { binding, dose_epoch } = window;
    if (!peer || !occupant || peer.stream_id !== binding.connection_id || !sameVisionScope(occupant.binding, binding)) {
      return Promise.reject(new Error("Vision binding unavailable."));
    }
    return peer.exchange(emitEvent ? VisionSocketEvent.MechanicalReady : null, emitEvent ? window : null, incoming => {
      const dose = matchDose(window, incoming);
      if (!dose || occupant.closedOperations.has(dose.logical_operation_id)) return;
      const { service_instance_id, task_id, action_id, vision_session_id, plan_revision } = binding;
      const target = { ...dose, service_instance_id, task_id, action_id, vision_session_id, plan_revision, dose_epoch };
      const brake = new VisionBrakeWatch(peer, binding, target, occupant.control.signal, occupant);
      occupant.active = brake;
      return { ...dose, brake };
    }, AbortSignal.any([signal, occupant.control.signal]));
  }

  watchControl(binding: VisionBinding, accept: Parameters<NonNullable<TitrationRunVision["watchControl"]>>[1]): () => void {
    const peer = this.socket.peer(), occupant = this.occupant;
    if (!peer || !occupant || peer.stream_id !== binding.connection_id || !sameVisionScope(occupant.binding, binding)) {
      throw new Error("Vision binding unavailable.");
    }
    return peer.watch(request => {
      const notice = matchNotice(binding, request);
      if (notice) return accept(notice, receipt => {
        if (receipt) peer.publish(VisionSocketEvent.VisionControlRecorded, { request_id: request.request_id, ...receipt });
        else peer.fail(request.request_id, true);
      });
      if (request.operation !== VisionSocketOperation.Stop || occupant.active !== null) return false;
      const stopped = stopPayload(request.payload);
      if (!stopped.valid || stopped.value.vision_session_id !== binding.vision_session_id || stopped.value.plan_revision !== binding.plan_revision
        || stopped.value.dose_epoch !== null || stopped.value.target_request_id !== null) return false;
      const { logical_operation_id } = stopped.value;
      occupant.closedOperations.add(logical_operation_id);
      peer.publish(VisionSocketEvent.BrakeCompleted, { request_id: request.request_id, target_request_id: null, dose_epoch: null, logical_operation_id,
        event_id: null, confirmed_steps: 0 });
      return true;
    });
  }

  review(input: ReviewInput, signal: AbortSignal): ReturnType<TitrationRunVision["review"]> {
    const peer = this.socket.peer(), occupant = this.occupant;
    if (peer === null || occupant === null || peer.stream_id !== occupant.binding.connection_id) {
      return Promise.reject(new Error("Vision binding unavailable."));
    }
    const { binding, control } = occupant;
    return peer.exchange(VisionSocketEvent.FinalReviewRequired, { ...input, binding }, request => matchReview(binding, input, request),
      AbortSignal.any([signal, control.signal]));
  }

  connectionLoss(binding: VisionBinding): AbortSignal | undefined {
    const occupant = this.occupant;
    return occupant && sameVisionScope(occupant.binding, binding) ? occupant.connection_loss : undefined;
  }

  release(binding: VisionBinding): void {
    const occupant = this.occupant;
    if (occupant?.binding.binding_id !== binding.binding_id || occupant.binding.connection_id !== binding.connection_id) return;
    this.occupant = null;
    occupant.control.abort(new Error("Vision binding released."));
  }
}
