import { matchesPublishedEntity } from "../../../domain/published-entity.js";
import { TitrationStage } from "../../../../../contracts/src/action-progress.js";
import { sameVisionScope } from "../../../domain/vision-binding.js";
import { Uuid } from "../../../../../contracts/src/common.js";
import { createValidator } from "../../../../../contracts/src/validation.js";
import { VisionReadySchema } from "../../../../../contracts/src/vision-session.js";
import type { VisionBinding, VisionReady } from "../../../../../contracts/src/vision-session.js";
import { findUnique, immutableCopy, sameValue } from "../../../domain/collections.js";
import type { Clock } from "../../../ports/clock.js";
import { VisionConnectionState } from "../../../ports/vision.js";
import type { VisionPort } from "../../../ports/vision.js";
import type { VisionCameraLease } from "../../service-cameras.js";
import type { ActionIdentity } from "../../actions/core/index.js";
import type { ActionType } from "../../../../../contracts/src/plan.js";
import {
  TitrationVisionContext, TitrationVisionError, TitrationVisionErrorCode as Code, requireVision,
  type TitrationVisionInput,
} from "../../actions/titration/index.js";

export enum VisionSessionPhase { Loading = "loading", Ready = "ready", Failed = "failed" }
export type VisionPreparationRequest = Readonly<{ task_id: string; expected_task_version: number; identity: ActionIdentity<ActionType.Titrate>; binding_id: string }>;
export type VisionCameraProvider = Readonly<{
  readonly directShowDevice?: boolean;
  deviceKeyForVision?(id: string): Promise<string | undefined>;
  acquireVision(id: string, abort?: AbortSignal): Promise<Pick<VisionCameraLease, "stream" | "release"> | undefined>;
}>;
export type TitrationVisionSessionOptions = Readonly<{
  vision: VisionPort; clock: Clock; service_instance_id: string; vision_ready_timeout_ms: number;
  read(task_id: string): TitrationVisionInput | null;
  cameras?: VisionCameraProvider;
}>;
type Session = { request: VisionPreparationRequest; context: TitrationVisionContext; controller: AbortController; deadline_ms: number;
  binding: VisionBinding | null; phase: VisionSessionPhase; error: TitrationVisionError | null; value: VisionReady | null; promise: Promise<VisionReady>;
  cameraLease: Pick<VisionCameraLease, "stream" | "release"> | null };
const validId = createValidator(Uuid), validReady = createValidator(VisionReadySchema);
function errorFor(error: unknown): TitrationVisionError { return error instanceof TitrationVisionError ? error : new TitrationVisionError(Code.Unavailable); }
export class TitrationVisionSession {
  readonly #options: TitrationVisionSessionOptions;
  #session: Session | null = null;
  constructor(options: TitrationVisionSessionOptions) {
    requireVision(validId(options.service_instance_id).valid && Number.isSafeInteger(options.vision_ready_timeout_ms)
      && options.vision_ready_timeout_ms > 0 && options.vision_ready_timeout_ms <= 2147483647, Code.InvalidInput);
    this.#options = { ...options };
  }
  status() { return immutableCopy({ phase: this.#session?.phase ?? null, binding: this.#session?.binding ?? null, code: this.#session?.error?.code ?? null }); }
  prepare(input: VisionPreparationRequest): Promise<VisionReady> {
    try {
      const request = immutableCopy(input), existing = this.#session;
      if (existing !== null) {
        requireVision(sameValue(request, existing.request), Code.Busy);
        if (existing.error !== null) throw existing.error;
        if (existing.phase === VisionSessionPhase.Ready) this.#checkedReady(existing);
        return existing.promise;
      }
      const current = this.#options.read(request.task_id); requireVision(current !== null);
      const context = TitrationVisionContext.forDelivery(current), actionProgress = context.progress;
      requireVision(validId(request.binding_id).valid && request.task_id === context.task.entity_id
        && request.expected_task_version === context.task.value.task_version && request.identity.action_id === actionProgress.action_id
        && request.identity.action_index === actionProgress.action_index && request.identity.node_id === actionProgress.node_id
        && request.identity.vision_session_id === actionProgress.vision_session_id, Code.InvalidInput);
      const session: Session = { request, context, controller: new AbortController(), deadline_ms: this.#options.clock.monotonicNow() + this.#options.vision_ready_timeout_ms,
        binding: null, phase: VisionSessionPhase.Loading, error: null, value: null, promise: Promise.resolve().then(() => this.#run(session)), cameraLease: null };
      this.#session = session; return session.promise;
    } catch (error) { return Promise.reject(errorFor(error)); }
  }
  ready(binding_id: string): VisionReady | null {
    const session = this.#session;
    if (session === null || session.request.binding_id !== binding_id || session.phase !== VisionSessionPhase.Ready) return null;
    try { this.#checkedReady(session); return session.value; } catch (error) { if (error instanceof TitrationVisionError) return null; throw error; }
  }
  static connectedBindingOf(session: TitrationVisionSession, binding_id: string): VisionBinding | null {
    return session && #session in session ? TitrationVisionSession.prototype.connectedBinding.call(session, binding_id) : null;
  }
  connectedBinding(binding_id: string): VisionBinding | null {
    const session = this.#session;
    if (session === null || session.request.binding_id !== binding_id || session.phase !== VisionSessionPhase.Ready || session.value === null) return null;
    try { this.#active(session); this.#owned(session); return session.binding; }
    catch (error) { this.#fail(session, error); return null; }
  }
  connectionLoss(binding_id: string): AbortSignal | undefined {
    const binding = this.connectedBinding(binding_id);
    return binding ? this.#options.vision.connectionLoss?.(binding) : undefined;
  }
  release(binding_id: string): boolean {
    const session = this.#session; if (session === null || session.request.binding_id !== binding_id) return false;
    session.controller.abort(new TitrationVisionError(Code.Cancelled));
    session.cameraLease?.release();
    session.cameraLease = null;
    if (session.binding !== null) this.#options.vision.release(session.binding);
    this.#session = null; return true;
  }
  #active(session: Session): void {
    session.controller.signal.throwIfAborted(); requireVision(this.#session === session, Code.Cancelled);
    if (session.phase === VisionSessionPhase.Loading) requireVision(this.#options.clock.monotonicNow() < session.deadline_ms, Code.Timeout);
  }
  #unchanged(session: Session): void {
    const current = this.#options.read(session.request.task_id);
    requireVision(current !== null, Code.StaleContext);
    if (session.phase === VisionSessionPhase.Ready && session.context.progress.stage !== TitrationStage.Vision
      && current.task.value.progress?.stage === TitrationStage.Vision && session.binding) {
      const mechanical = TitrationVisionContext.create(current), binding = session.binding;
      requireVision(current.device.value.communication_generation === session.context.device.value.communication_generation
        && sameVisionScope(binding, mechanical.binding(binding.service_instance_id, binding.binding_id, binding.connection_id)), Code.StaleContext);
      return;
    }
    requireVision(matchesPublishedEntity(current.task, session.context.task) && matchesPublishedEntity(current.device, session.context.device), Code.StaleContext);
  }
  #owned(session: Session): void {
    const binding = session.binding;
    requireVision(binding !== null && findUnique(this.#options.vision.connections(), connection => connection.connection_id === binding.connection_id
      && connection.state === VisionConnectionState.Occupied && connection.binding_id === binding.binding_id) !== undefined, Code.Unavailable);
  }
  #fail(session: Session, cause: unknown): TitrationVisionError {
    const error = errorFor(cause); session.phase = VisionSessionPhase.Failed; session.error = error; session.controller.abort(error);
    session.cameraLease?.release(); session.cameraLease = null;
    return error;
  }
  #checkedReady(session: Session): void {
    try { this.#active(session); this.#unchanged(session); this.#owned(session); } catch (error) { throw this.#fail(session, error); }
  }
  async #perform(session: Session): Promise<VisionReady> {
    this.#active(session); this.#unchanged(session);
    const cameraId = session.context.project.content.camera_id;
    let cameraStream = null, cameraDeviceKey: string | undefined;
    if (cameraId !== undefined && (!session.context.task.value.mock || this.#options.cameras !== undefined)) {
      requireVision(this.#options.cameras !== undefined, Code.Unavailable);
      if (this.#options.cameras.directShowDevice) {
        cameraDeviceKey = await this.#options.cameras.deviceKeyForVision?.(cameraId);
        requireVision(cameraDeviceKey !== undefined, Code.Unavailable);
      } else {
        const lease = await this.#options.cameras.acquireVision(cameraId, session.controller.signal);
        requireVision(lease !== undefined, Code.Unavailable);
        session.cameraLease = lease;
        cameraStream = lease.stream;
      }
    }
    const connections = this.#options.vision.connections();
    let connection = connections.find(value => value.state === VisionConnectionState.Available && value.binding_id === null);
    if (connection === undefined) {
      requireVision(!connections.some(value => value.state === VisionConnectionState.Occupied), Code.ConnectionOccupied);
      const connection_id = await this.#options.vision.waitForConnection(session.controller.signal, session.context.task.value.mock);
      this.#active(session); this.#unchanged(session);
      connection = findUnique(this.#options.vision.connections().filter(value => value.state === VisionConnectionState.Available), value => value.connection_id === connection_id);
      requireVision(connection !== undefined, Code.Unavailable);
    }
    this.#unchanged(session); this.#active(session);
    session.binding = session.context.binding(this.#options.service_instance_id, session.request.binding_id, connection.connection_id);
    const delivery = session.context.delivery(session.binding, cameraStream, cameraDeviceKey); this.#active(session);
    const returned = await this.#options.vision.deliver(delivery, session.controller.signal); this.#active(session);
    const checked = validReady(returned);
    requireVision(checked.valid && checked.value.camera_ready && checked.value.model_ready && sameValue(checked.value.binding, session.binding), Code.InvalidReady);
    this.#unchanged(session); this.#owned(session); return immutableCopy(checked.value);
  }
  async #run(session: Session): Promise<VisionReady> {
    const timer = new AbortController(), signal = session.controller.signal;
    let abort = () => {};
    const cancelled = new Promise<never>((_resolve, reject) => { abort = () => reject(signal.reason);
      if (signal.aborted) abort(); else signal.addEventListener("abort", abort, { once: true }); });
    const remaining = Math.max(0, session.deadline_ms - this.#options.clock.monotonicNow());
    void Promise.resolve().then(() => this.#options.clock.sleep(Math.max(0, session.deadline_ms - this.#options.clock.monotonicNow()), timer.signal)).then(() => session.controller.abort(new TitrationVisionError(Code.Timeout)), error => {
      if (!timer.signal.aborted) session.controller.abort(errorFor(error));
    });
    try {
      if (remaining <= 0) session.controller.abort(new TitrationVisionError(Code.Timeout));
      const value = await Promise.race([this.#perform(session), cancelled]); this.#checkedReady(session);
      session.value = value; session.phase = VisionSessionPhase.Ready; return value;
    } catch (error) { throw this.#fail(session, error); }
    finally { timer.abort(); signal.removeEventListener("abort", abort); }
  }
}
