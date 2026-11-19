import { Type } from "@sinclair/typebox";
import { VisionBindingSchema } from "../../../contracts/src/vision-session.js";
import type { VisionBinding, VisionReady } from "../../../contracts/src/vision-session.js";
import { createValidator } from "../../../contracts/src/validation.js";
import { sameValue } from "../domain/collections.js";
import { VisionConnectionState } from "../ports/vision.js";
import type { VisionConnection, VisionPort, VisionProjectDelivery } from "../ports/vision.js";
import { VisionSocketEvent } from "./m1-vision-socket.js";
import type { M1VisionSocket, VisionSocketRequest } from "./m1-vision-socket.js";

export enum VisionSocketOperation { Ready = "vision_ready" }
const { vision_session_id, plan_revision, vision_project_id, vision_project_version, project_hash } = VisionBindingSchema.properties;
const readyPayload = createValidator(Type.Object({ vision_session_id, plan_revision, vision_project_id, vision_project_version, project_hash,
  camera_ready: Type.Boolean(), model_ready: Type.Boolean() }, { additionalProperties: false }));

function matchReady(binding: VisionBinding, request: VisionSocketRequest): VisionReady | undefined {
  if (request.operation !== VisionSocketOperation.Ready) return undefined;
  const parsed = readyPayload(request.payload);
  if (!parsed.valid) return undefined;
  const { camera_ready, model_ready, ...scope } = parsed.value;
  const expected = { vision_session_id: binding.vision_session_id, plan_revision: binding.plan_revision, vision_project_id: binding.vision_project_id,
    vision_project_version: binding.vision_project_version, project_hash: binding.project_hash };
  return sameValue(scope, expected) ? { binding, camera_ready, model_ready } : undefined;
}

export class SocketVisionPort implements VisionPort {
  private occupant: Readonly<{ binding: VisionBinding; control: AbortController }> | null = null;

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
    this.occupant = { binding, control };
    try {
      return await peer.exchange(VisionSocketEvent.Context, delivery, request => matchReady(binding, request), AbortSignal.any([signal, control.signal]));
    } catch (cause) {
      this.release(binding);
      throw cause;
    }
  }

  release(binding: VisionBinding): void {
    const occupant = this.occupant;
    if (!occupant || !sameValue(occupant.binding, binding)) return;
    this.occupant = null;
    occupant.control.abort(new Error("Vision binding released."));
  }
}
