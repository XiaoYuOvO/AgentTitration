import { Type } from "@sinclair/typebox";
import { VisionBindingSchema } from "../../../contracts/src/vision-session.js";
import type { VisionBinding, VisionReady } from "../../../contracts/src/vision-session.js";
import { createValidator } from "../../../contracts/src/validation.js";
import { Uuid } from "../../../contracts/src/common.js";
import { TitrationSegmentRequestSchema } from "../../../contracts/src/titration-segment.js";
import type { SavedTitrationSegment, TitrationSegmentRequest } from "../../../contracts/src/titration-segment.js";
import { NativeOperation } from "../../../contracts/src/device.js";
import { FinalReviewOutcome } from "../../../contracts/src/titration-lifecycle-commit.js";
import type { TitrationRunBrake, TitrationRunVision, TitrationRunWindow } from "../application/tasks/titration-run-driver.js";
import { sameValue } from "../domain/collections.js";
import { sameVisionScope } from "../domain/vision-binding.js";
import { VisionConnectionState } from "../ports/vision.js";
import type { VisionConnection, VisionPort, VisionProjectDelivery } from "../ports/vision.js";
import { VisionSocketEvent } from "./m1-vision-socket.js";
import type { M1VisionSocket, VisionSocketPeer, VisionSocketRequest } from "./m1-vision-socket.js";

export enum VisionSocketOperation { Ready = "vision_ready", Segment = "titration_segment", Brake = "brake_segment", Completed = "vision_completed", NeedsMore = "vision_needs_more" }
export enum VisionCompletionReason { AllEndpointsCompleted = "all_endpoints_completed" }
const { vision_session_id, plan_revision, vision_project_id, vision_project_version, project_hash } = VisionBindingSchema.properties;
const readyPayload = createValidator(Type.Object({ vision_session_id, plan_revision, vision_project_id, vision_project_version, project_hash,
  camera_ready: Type.Boolean(), model_ready: Type.Boolean() }, { additionalProperties: false }));
const { dose_epoch, logical_operation_id, volume_ml } = TitrationSegmentRequestSchema.properties;
const segmentPayload = createValidator(Type.Object({ vision_session_id, plan_revision, dose_epoch, logical_operation_id, volume_ml }, { additionalProperties: false }));
const brakePayload = createValidator(Type.Object({ vision_session_id, plan_revision, dose_epoch, target_request_id: Uuid }, { additionalProperties: false }));
const reviewFields = { vision_session_id, plan_revision, final_review_id: Uuid };
const reviewHandlers = Object.freeze({
  [VisionSocketOperation.Completed]: { outcome: FinalReviewOutcome.Completed,
    validate: createValidator(Type.Object({ ...reviewFields, reason: Type.Literal(VisionCompletionReason.AllEndpointsCompleted) }, { additionalProperties: false })) },
  [VisionSocketOperation.NeedsMore]: { outcome: FinalReviewOutcome.NeedsMore,
    validate: createValidator(Type.Object(reviewFields, { additionalProperties: false })) },
} as const);
type ReviewInput = Parameters<TitrationRunVision["review"]>[0];

function matchReady(binding: VisionBinding, request: VisionSocketRequest): VisionReady | undefined {
  if (request.operation !== VisionSocketOperation.Ready) return undefined;
  const parsed = readyPayload(request.payload);
  if (!parsed.valid) return undefined;
  const { camera_ready, model_ready, ...scope } = parsed.value;
  const expected = { vision_session_id: binding.vision_session_id, plan_revision: binding.plan_revision, vision_project_id: binding.vision_project_id,
    vision_project_version: binding.vision_project_version, project_hash: binding.project_hash };
  return sameValue(scope, expected) ? { binding, camera_ready, model_ready } : undefined;
}

function matchDose(window: TitrationRunWindow, request: VisionSocketRequest) {
  if (request.operation !== VisionSocketOperation.Segment) return undefined;
  const parsed = segmentPayload(request.payload);
  if (!parsed.valid) return undefined;
  const input = parsed.value;
  if (input.vision_session_id !== window.binding.vision_session_id || input.plan_revision !== window.binding.plan_revision || input.dose_epoch !== window.dose_epoch) return undefined;
  return { request_id: request.request_id, logical_operation_id: input.logical_operation_id, volume_ml: input.volume_ml };
}

function matchReview(binding: VisionBinding, review: ReviewInput, request: VisionSocketRequest) {
  const operation = request.operation;
  if (operation !== VisionSocketOperation.Completed && operation !== VisionSocketOperation.NeedsMore) return undefined;
  const handler = reviewHandlers[operation], parsed = handler.validate(request.payload);
  if (!parsed.valid) return undefined;
  const input = parsed.value;
  if (input.vision_session_id !== binding.vision_session_id || input.plan_revision !== binding.plan_revision || input.final_review_id !== review.final_review_id) return undefined;
  return { final_review_id: review.final_review_id, outcome: handler.outcome };
}

function brakeSteps(segment: SavedTitrationSegment) {
  const before = segment.reserve.draft.changes[0].replacement.value;
  const after = segment.settle?.draft.changes[0].replacement.value;
  const command = before.inflight_unit?.command;
  const action_id = segment.reserve.draft.payload.request.action_id;
  const baseline = before.budgets.find(entry => entry.action_id === action_id);
  const current = after?.budgets.find(entry => entry.action_id === action_id);
  if (!after || !baseline || !current || command?.operation !== NativeOperation.PumpMove) return;
  const count = Number(BigInt(current.used_steps) - BigInt(baseline.used_steps));
  return { confirmed_steps: count * Math.sign(command.params.delta_steps), progress_seq: after.progress_seq };
}

class VisionBrakeWatch implements TitrationRunBrake {
  private readonly abort = new AbortController();
  private readonly unwatch: () => void;
  private request_id: string | undefined;
  readonly control = { signal: this.abort.signal, registered: () => this.ready() };

  constructor(private readonly peer: VisionSocketPeer, private readonly binding: VisionBinding,
    private readonly target: TitrationSegmentRequest, release: AbortSignal) {
    const unsubscribe = peer.watch(request => this.match(request));
    this.unwatch = () => {
      unsubscribe();
      release.removeEventListener("abort", this.unwatch);
    };
    release.addEventListener("abort", this.unwatch, { once: true });
  }

  private ready(): void {
    const { request_id, logical_operation_id, dose_epoch } = this.target;
    this.peer.publish(VisionSocketEvent.SegmentRegistered, { binding: this.binding, request_id, logical_operation_id, dose_epoch });
  }

  private match(request: VisionSocketRequest): boolean {
    if (request.operation !== VisionSocketOperation.Brake || request.request_id === this.target.request_id) return false;
    const parsed = brakePayload(request.payload);
    if (!parsed.valid) return false;
    const scope = parsed.value;
    if (scope.vision_session_id !== this.target.vision_session_id || scope.plan_revision !== this.target.plan_revision
      || scope.dose_epoch !== this.target.dose_epoch || scope.target_request_id.toLowerCase() !== this.target.request_id) return false;
    if (this.request_id !== undefined) return this.request_id === request.request_id;
    this.request_id = request.request_id;
    this.abort.abort();
    return true;
  }

  finish(segment: SavedTitrationSegment | null): void {
    this.unwatch();
    const request_id = this.request_id;
    if (!request_id) return;
    const { request_id: target_request_id, dose_epoch, logical_operation_id } = this.target;
    const steps = segment?.settle && brakeSteps(segment);
    if (!steps || !segment?.settle) { this.peer.fail(request_id, true); return; }
    this.peer.publish(VisionSocketEvent.BrakeCompleted, { request_id, target_request_id, dose_epoch, logical_operation_id,
      event_id: segment.settle.receipt.event_id, ...steps });
  }
}

export class SocketVisionPort implements VisionPort, TitrationRunVision {
  private occupant: Readonly<{ binding: VisionBinding; control: AbortController; connection_loss: AbortSignal }> | null = null;

  constructor(private readonly socket: M1VisionSocket) {}

  connections(): readonly VisionConnection[] {
    const connection_id = this.socket.peer()?.stream_id;
    if (!connection_id) return [];
    const binding = this.occupant?.binding;
    return binding?.connection_id === connection_id ? [{ connection_id, state: VisionConnectionState.Occupied, binding_id: binding.binding_id }]
      : [{ connection_id, state: VisionConnectionState.Available, binding_id: null }];
  }

  async start(signal: AbortSignal): Promise<string> { return (await this.socket.waitForPeer(signal)).stream_id; }

  async deliver(delivery: VisionProjectDelivery, signal: AbortSignal): Promise<VisionReady> {
    signal.throwIfAborted();
    const peer = this.socket.peer(), { binding } = delivery;
    if (peer === null || peer.stream_id !== binding.connection_id || this.occupant !== null) throw new Error("Vision binding unavailable.");
    const control = new AbortController();
    this.occupant = { binding, control, connection_loss: peer.connection_loss };
    try {
      return await peer.exchange(VisionSocketEvent.Context, delivery, request => matchReady(binding, request), AbortSignal.any([signal, control.signal]));
    } catch (cause) {
      this.release(binding);
      throw cause;
    }
  }

  nextDose(window: TitrationRunWindow, signal: AbortSignal): ReturnType<TitrationRunVision["nextDose"]> {
    const peer = this.socket.peer(), occupant = this.occupant, { binding, dose_epoch } = window;
    if (!peer || !occupant || peer.stream_id !== binding.connection_id || !sameVisionScope(occupant.binding, binding)) {
      return Promise.reject(new Error("Vision binding unavailable."));
    }
    return peer.exchange(VisionSocketEvent.MechanicalReady, window, incoming => {
      const dose = matchDose(window, incoming);
      if (!dose) return;
      const { service_instance_id, task_id, action_id, vision_session_id, plan_revision } = binding;
      const target = { ...dose, service_instance_id, task_id, action_id, vision_session_id, plan_revision, dose_epoch };
      return { ...dose, brake: new VisionBrakeWatch(peer, binding, target, occupant.control.signal) };
    }, AbortSignal.any([signal, occupant.control.signal]));
  }

  review(input: ReviewInput, signal: AbortSignal): ReturnType<TitrationRunVision["review"]> {
    const binding = this.occupant?.binding;
    if (!binding) return Promise.reject(new Error("Vision binding unavailable."));
    return this.exchange(VisionSocketEvent.FinalReviewRequired, { ...input, binding }, binding, request => matchReview(binding, input, request), signal);
  }

  private exchange<T>(event: VisionSocketEvent, data: object, binding: VisionBinding,
    match: (request: VisionSocketRequest) => T | undefined, signal: AbortSignal): Promise<T> {
    const peer = this.socket.peer(), occupant = this.occupant;
    if (peer === null || peer.stream_id !== binding.connection_id || !occupant || !sameVisionScope(occupant.binding, binding)) {
      return Promise.reject(new Error("Vision binding unavailable."));
    }
    return peer.exchange(event, data, match, AbortSignal.any([signal, occupant.control.signal]));
  }

  connectionLoss(binding: VisionBinding): AbortSignal | undefined {
    const occupant = this.occupant;
    return occupant && sameVisionScope(occupant.binding, binding) ? occupant.connection_loss : undefined;
  }

  release(binding: VisionBinding): void {
    const occupant = this.occupant;
    if (!occupant || !sameValue(occupant.binding, binding)) return;
    this.occupant = null;
    occupant.control.abort(new Error("Vision binding released."));
  }
}
