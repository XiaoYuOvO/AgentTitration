import { describe, expect, it } from "vitest";
import { ActionType } from "../../../contracts/src/plan.js";
import type { VisionBinding } from "../../../contracts/src/vision-session.js";
import { TitrationVisionErrorCode as Code } from "../../src/application/actions/titration-vision-context.js";
import { TitrationDispenseValveReservation } from "../../src/application/tasks/titration/titration-dispense-valve-transition.js";
import { TitrationVisionSession, VisionSessionPhase } from "../../src/application/tasks/titration/titration-vision-session.js";
import type { Clock } from "../../src/ports/clock.js";
import { VisionConnectionState } from "../../src/ports/vision.js";
import type { VisionPort } from "../../src/ports/vision.js";
import { fixtureId } from "../fixtures/action-context.js";
import { createTitrationDispenseValveInput } from "../fixtures/titration-dispense-valve.js";
import { createWaterValveObservation, waterValveBinding } from "../fixtures/water-valve.js";

async function setup(initial_connection = true) {
  const input = await createTitrationDispenseValveInput(), reservation = TitrationDispenseValveReservation.create(input);
  const settled = reservation.settle({ ...input, task: reservation.reservation.changes[0].replacement, device: reservation.reservation.changes[1].replacement },
    waterValveBinding, createWaterValveObservation(reservation), fixtureId(7400));
  const original = { task: settled.changes[0].replacement, device: settled.changes[1].replacement };
  let current = original, time = 0, connected = initial_connection, binding: VisionBinding | null = null, reads = 0, delivered = 0;
  let afterOwned = () => {}, afterStart = () => {}, afterLoad = () => {};
  const clock: Clock = { now: () => time, monotonicNow: () => time,
    sleep: (_duration, signal) => new Promise<void>((_resolve, reject) => {
      const abort = () => reject(signal?.reason); if (signal?.aborted) abort(); else signal?.addEventListener("abort", abort, { once: true });
    }) };
  const port: VisionPort = {
    connections() {
      reads += 1;
      if (binding !== null && reads === 2) queueMicrotask(() => afterOwned());
      return !connected ? [] : binding === null ? [{ connection_id: fixtureId(7401), state: VisionConnectionState.Available, binding_id: null }]
        : [{ connection_id: fixtureId(7401), state: VisionConnectionState.Occupied, binding_id: binding.binding_id }];
    },
    async waitForConnection() { connected = true; afterStart(); return fixtureId(7401); },
    async deliver(delivery) { delivered += 1; binding = delivery.binding; afterLoad(); return { binding, camera_ready: true, model_ready: true }; },
    release(released) { if (released.binding_id === binding?.binding_id) binding = null; },
  };
  const parent = original.task.value.progress;
  if (parent?.action !== ActionType.Titrate || parent.completed) throw new Error("Vision progress required.");
  const request = { task_id: original.task.entity_id, expected_task_version: original.task.value.task_version, binding_id: fixtureId(7402),
    identity: { action_id: parent.action_id, action_index: parent.action_index, node_id: parent.node_id, vision_session_id: parent.vision_session_id } };
  const session = new TitrationVisionSession({ vision: port, clock, service_instance_id: waterValveBinding.service_instance_id, vision_ready_timeout_ms: 100, read: () => current });
  return { original, request, session, deliveries: () => delivered, setTime: (value: number) => { time = value; },
    onOwned: (callback: () => void) => { afterOwned = callback; }, onStart: (callback: () => void) => { afterStart = callback; }, onLoad: (callback: () => void) => { afterLoad = callback; },
    changeEntity: () => { current = { ...current, device: { ...current.device, version: current.device.version + 1 } }; }, disconnect: () => { connected = false; } };
}
describe("滴定视觉最终就绪发布时序", () => {
  it.each([false, true])("perform完成后的microtask改变实体或断开连接时原prepare拒绝（断开=%s）", async disconnected => {
    const env = await setup(); env.onOwned(disconnected ? env.disconnect : env.changeEntity);
    await expect(env.session.prepare(env.request)).rejects.toMatchObject({ code: disconnected ? Code.Unavailable : Code.StaleContext });
    expect(env.session.status().phase).toBe(VisionSessionPhase.Failed); expect(env.session.ready(env.request.binding_id)).toBeNull();
    expect(env.deliveries()).toBe(1); env.session.release(env.request.binding_id);
  });
  it("启动迟到且超时回调尚未执行时，单调截止检查阻止项目交付", async () => {
    const env = await setup(false); env.onStart(() => env.setTime(101));
    await expect(env.session.prepare(env.request)).rejects.toMatchObject({ code: Code.Timeout });
    expect(env.deliveries()).toBe(0); expect(env.session.status().code).toBe(Code.Timeout); env.session.release(env.request.binding_id);
  });
  it("加载迟到且超时回调尚未执行时，单调截止检查拒绝就绪", async () => {
    const env = await setup(); env.onLoad(() => env.setTime(101));
    await expect(env.session.prepare(env.request)).rejects.toMatchObject({ code: Code.Timeout });
    expect(env.session.status().phase).toBe(VisionSessionPhase.Failed); expect(env.session.ready(env.request.binding_id)).toBeNull(); env.session.release(env.request.binding_id);
  });
  it("perform返回后的microtask越过原截止点时最终发布仍拒绝", async () => {
    const env = await setup(); env.onOwned(() => env.setTime(101));
    await expect(env.session.prepare(env.request)).rejects.toMatchObject({ code: Code.Timeout });
    expect(env.session.ready(env.request.binding_id)).toBeNull(); env.session.release(env.request.binding_id);
  });
  it("已Ready会话在加载期限后仍按当前实体和连接判断，不重新计加载期限", async () => {
    const env = await setup(), ready = await env.session.prepare(env.request); env.setTime(1000);
    expect(env.session.ready(env.request.binding_id)).toEqual(ready); expect(await env.session.prepare(env.request)).toEqual(ready);
    expect(env.deliveries()).toBe(1); expect(env.session.release(env.request.binding_id)).toBe(true);
  });
});
