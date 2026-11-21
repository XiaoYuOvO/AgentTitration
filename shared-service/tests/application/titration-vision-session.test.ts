import { describe, expect, it } from "vitest";
import { TitrationStage } from "../../../contracts/src/action-progress.js";
import { TransferStage } from "../../../contracts/src/action-subprogress.js";
import type { VisionBinding, VisionReady } from "../../../contracts/src/vision-session.js";
import { TitrationVisionError, TitrationVisionErrorCode as Code } from "../../src/application/actions/titration-vision-context.js";
import type { TitrationVisionInput } from "../../src/application/actions/titration-vision-context.js";
import { TitrationDispenseValveExecutor } from "../../src/application/tasks/primitives/valve-executors.js";
import { TitrationVisionSession, VisionSessionPhase as Phase } from "../../src/application/tasks/titration/titration-vision-session.js";
import { WaterValveExecutionStatus } from "../../src/application/tasks/primitives/water-valve-execution.js";
import { SimulatedVisionPort } from "../../src/infrastructure/simulation/simulated-vision-port.js";
import type { SimulatedVisionOptions } from "../../src/infrastructure/simulation/simulated-vision-port.js";
import { VisionConnectionState } from "../../src/ports/vision.js";
import type { VisionPort, VisionProjectDelivery } from "../../src/ports/vision.js";
import { fixtureId } from "../fixtures/action-context.js";
import { titrationDispenseValveRuntime } from "../fixtures/titration-dispense-valve.js";
import { createTitrationVisionInput as fixture, flushVisionMicrotasks as flush, VisionTestClock,
  visionBindingId, visionConnectionId, visionParent, visionRequest, visionServiceId } from "../fixtures/titration-vision.js";

function session(input: TitrationVisionInput, vision: VisionPort, clock: VisionTestClock, read = (task_id: string): TitrationVisionInput | null => task_id === input.task.entity_id ? input : null) {
  return new TitrationVisionSession({ vision, clock, service_instance_id: visionServiceId, vision_ready_timeout_ms: 100, read });
}
function setup(input: TitrationVisionInput, options: Partial<SimulatedVisionOptions> = {}) {
  const clock = new VisionTestClock(), vision = new SimulatedVisionPort({ clock, connection_id: visionConnectionId, ...options });
  return { clock, vision, actor: session(input, vision, clock) };
}
async function rejected(promise: Promise<VisionReady>, code: Code): Promise<void> {
  await expect(promise).rejects.toBeInstanceOf(TitrationVisionError);
  await expect(promise).rejects.toMatchObject({ code });
}
function gate() { let resolve = () => {}; const promise = new Promise<void>(done => { resolve = done; }); return { promise, resolve }; }
class LateStartVisionPort extends SimulatedVisionPort {
  readonly held = gate();
  override async waitForConnection(_signal: AbortSignal): Promise<string> {
    const id = await super.waitForConnection(new AbortController().signal); await this.held.promise; return id;
  }
}
class LateReadyVisionPort extends SimulatedVisionPort {
  readonly held = gate();
  override async deliver(context: VisionProjectDelivery, _signal: AbortSignal): Promise<VisionReady> {
    const ready = await super.deliver(context, new AbortController().signal);
    if (this.deliveries().length === 1) await this.held.promise;
    return ready;
  }
}

describe("滴定视觉会话", () => {
  it.each([false, true])("真实Worker排液阀交接Vision/Done后加载固定项目，实体库存预算及空窗口保持（已完整取液=%s）", async completed => {
    const env = await titrationDispenseValveRuntime(completed);
    try {
      expect((await new TitrationDispenseValveExecutor(env.options).execute(env.request())).status).toBe(WaterValveExecutionStatus.Succeeded);
      const before = structuredClone(env.current()), inventories = env.input.inventories.map(value => env.writer.readInventory(value.entity_id));
      const bytes = Buffer.from(env.files.bytes), input = env.current(), parent = visionParent(input), { clock, vision, actor } = setup(input);
      expect(parent.dependency_versions.sources).toHaveLength(completed ? 1 : 0);
      const request = visionRequest(input), pending = actor.prepare(request);
      expect(actor.prepare(structuredClone(request))).toBe(pending);
      const ready = await pending;
      expect(ready).toMatchObject({ binding: { binding_id: visionBindingId, connection_id: visionConnectionId,
        task_id: input.task.entity_id, task_version: input.task.value.task_version, device_version: input.device.version,
        progress_seq: input.task.value.progress_seq, vision_session_id: parent.vision_session_id }, camera_ready: true, model_ready: true });
      expect(actor.status()).toEqual({ phase: Phase.Ready, binding: ready.binding, code: null }); expect(actor.ready(visionBindingId)).toBe(ready);
      expect(actor.prepare(request)).toBe(pending); expect(await actor.prepare(request)).toBe(ready);
      expect(vision.startCount()).toBe(0); expect(vision.deliveries()).toHaveLength(1);
      const delivery = vision.deliveries()[0]!;
      expect(delivery).toMatchObject({ binding: ready.binding, project: input.task.value.acceptance_resources!.projects[0],
        models: input.task.value.acceptance_resources!.models, layout: input.task.value.snapshot.layout, mechanical_stage: TitrationStage.Vision,
        dose_epoch: null, budget_nl: "575", used_steps: "0", reserved_steps: "0", syringe_contents: input.device.value.liquid_path.syringe_contents });
      expect(parent).toMatchObject({ stage: TitrationStage.Vision, pending_unit_id: null, dose_epoch: null, active_segment: null,
        refill_request: null, refill_stage: null, final_review: null, endpoint: null, clean_progress: null,
        transfer_progress: { stage: TransferStage.Done, selected_steps: "0", confirmed_steps: "0", pending_unit_id: null } });
      expect(env.current().task).toEqual(before.task); expect(env.current().device).toEqual(before.device);
      expect(env.input.inventories.map(value => env.writer.readInventory(value.entity_id))).toEqual(inventories); expect(env.files.bytes).toEqual(bytes);
      for (const value of [ready, ready.binding, delivery, delivery.project.content, delivery.models, delivery.syringe_contents.value]) expect(Object.isFrozen(value)).toBe(true);
      expect(clock.pending()).toBe(0);
    } finally { await env.port.close(); }
  }, 60000);

  it("无连接时只模拟启动一次，释放后保留空闲连接并复用", async () => {
    const input = await fixture(), { clock, vision, actor } = setup(input, { connected: false });
    expect(actor.status()).toEqual({ phase: null, binding: null, code: null }); expect(vision.connections()).toEqual([]);
    const ready = await actor.prepare(visionRequest(input));
    expect(vision.startCount()).toBe(1); expect(vision.connections()).toEqual([{ connection_id: visionConnectionId, state: VisionConnectionState.Occupied, binding_id: visionBindingId }]);
    expect(actor.release(fixtureId(7499))).toBe(false); expect(actor.ready(visionBindingId)).toBe(ready);
    expect(actor.release(visionBindingId)).toBe(true); expect(actor.ready(visionBindingId)).toBeNull();
    expect(actor.status()).toEqual({ phase: null, binding: null, code: null });
    expect(vision.connections()).toEqual([{ connection_id: visionConnectionId, state: VisionConnectionState.Available, binding_id: null }]);
    const next = await actor.prepare(visionRequest(input, fixtureId(7420)));
    expect(next.binding.binding_id).toBe(fixtureId(7420)); expect(vision.startCount()).toBe(1); expect(vision.deliveries()).toHaveLength(2); expect(clock.pending()).toBe(0);
  });

  it("加载中相同请求复用Promise和原期限，其他请求Busy，错ID不能释放新绑定", async () => {
    const input = await fixture(), before = structuredClone(input), { clock, vision, actor } = setup(input, { load_delay_ms: 20 }), request = visionRequest(input);
    const pending = actor.prepare(request); expect(actor.prepare(structuredClone(request))).toBe(pending); await flush();
    expect(actor.status()).toMatchObject({ phase: Phase.Loading, binding: { binding_id: visionBindingId }, code: null });
    await rejected(actor.prepare({ ...request, binding_id: fixtureId(7421) }), Code.Busy);
    clock.advance(10); expect(actor.prepare(request)).toBe(pending); clock.advance(10);
    const ready = await pending; expect(actor.prepare(request)).toBe(pending); expect(actor.ready(fixtureId(7499))).toBeNull();
    expect(vision.deliveries()).toHaveLength(1); expect(clock.durations.filter(value => value === 100)).toHaveLength(1);
    expect(actor.release(visionBindingId)).toBe(true);
    const nextRequest = visionRequest(input, fixtureId(7421)), next = actor.prepare(nextRequest); await flush();
    expect(actor.release(visionBindingId)).toBe(false); clock.advance(20);
    expect((await next).binding.binding_id).toBe(fixtureId(7421)); expect(ready.binding.binding_id).toBe(visionBindingId); expect(input).toEqual(before);
  });

  it("他项目占用时拒绝启动和交付，失败保持原错误直到显式释放", async () => {
    const input = await fixture(), occupied = fixtureId(7422), { vision, actor } = setup(input, { occupied_binding_id: occupied }), request = visionRequest(input);
    const first = actor.prepare(request); await rejected(first, Code.ConnectionOccupied);
    const error = await first.catch(value => value);
    await expect(actor.prepare(request)).rejects.toBe(error);
    expect(actor.status()).toEqual({ phase: Phase.Failed, binding: null, code: Code.ConnectionOccupied });
    expect(vision.startCount()).toBe(0); expect(vision.deliveries()).toEqual([]);
    expect(actor.release(visionBindingId)).toBe(true); expect(vision.connections()[0]!.binding_id).toBe(occupied);
  });

  it("错误任务版本、动作、步骤父node及视觉身份在交付前拒绝", async () => {
    const input = await fixture(), { vision, actor } = setup(input), request = visionRequest(input);
    for (const invalid of [{ ...request, expected_task_version: request.expected_task_version + 1 }, { ...request, binding_id: "invalid" },
      { ...request, identity: { ...request.identity, action_id: fixtureId(7423) } },
      { ...request, identity: { ...request.identity, action_index: request.identity.action_index + 1 } },
      { ...request, identity: { ...request.identity, node_id: visionParent(input).transfer_progress!.node_id } },
      { ...request, identity: { ...request.identity, vision_session_id: fixtureId(7424) } }]) await rejected(actor.prepare(invalid), Code.InvalidInput);
    expect(vision.deliveries()).toEqual([]); expect(vision.startCount()).toBe(0); expect(actor.status().phase).toBeNull();
  });

  it("绑定所有字段须匹配，严格回显与camera/model声明任一错误均拒绝", async () => {
    const input = await fixture(), before = structuredClone(input), notReady: Partial<SimulatedVisionOptions>[] = [{ camera_ready: false }, { model_ready: false }];
    for (const options of notReady) {
      const { vision, actor } = setup(input, options); await rejected(actor.prepare(visionRequest(input)), Code.InvalidReady);
      expect(actor.ready(visionBindingId)).toBeNull(); actor.release(visionBindingId);
      expect(vision.connections()[0]!.state).toBe(VisionConnectionState.Available);
    }
    const bindingEdits: Partial<VisionBinding>[] = [
      { service_instance_id: fixtureId(7430) }, { task_id: fixtureId(7430) }, { task_version: input.task.value.task_version + 1 },
      { device_id: fixtureId(7430) }, { device_version: input.device.version + 1 }, { progress_seq: input.task.value.progress_seq + 1 },
      { action_id: fixtureId(7430) }, { action_index: 1 }, { plan_revision: visionParent(input).plan_revision + 1 },
      { vision_session_id: fixtureId(7430) }, { target_tube: 1 }, { binding_id: fixtureId(7430) }, { connection_id: fixtureId(7430) },
      { vision_project_id: fixtureId(7430) }, { vision_project_version: 2 }, { project_hash: "f".repeat(64) },
    ];
    const edits: ((ready: VisionReady) => VisionReady)[] = [
      ...bindingEdits.map(fields => (ready: VisionReady) => ({ ...ready, binding: { ...ready.binding, ...fields } })),
      ready => { const copy = structuredClone(ready); Reflect.set(copy, "extra", true); return copy; },
      ready => { const copy = structuredClone(ready); Reflect.set(copy.binding, "extra", true); return copy; },
      ready => { const copy = structuredClone(ready); Reflect.deleteProperty(copy, "model_ready"); return copy; },
    ];
    for (const edit of edits) {
      const clock = new VisionTestClock(), simulated = new SimulatedVisionPort({ clock, connection_id: visionConnectionId });
      const vision: VisionPort = { connections: () => simulated.connections(), waitForConnection: signal => simulated.waitForConnection(signal), release: binding => simulated.release(binding),
        async deliver(context, signal) { return edit(await simulated.deliver(context, signal)); } };
      const actor = session(input, vision, clock); await rejected(actor.prepare(visionRequest(input)), Code.InvalidReady);
      expect(actor.status()).toMatchObject({ phase: Phase.Failed, code: Code.InvalidReady }); expect(actor.ready(visionBindingId)).toBeNull();
      expect(actor.release(visionBindingId)).toBe(true); expect(simulated.connections()[0]!.state).toBe(VisionConnectionState.Available);
    }
    expect(input).toEqual(before);
  });

  it("机械或固定资源前提不足时保持实体且零启动零交付", async () => {
    const base = await fixture();
    for (const edit of [(input: typeof base) => Reflect.set(input.device.value.liquid_path.valve.output_us, "value", 0),
      (input: typeof base) => Reflect.set(input.task.value.acceptance_resources!, "models", [])]) {
      const input = structuredClone(base); edit(input); const before = structuredClone(input), { vision, actor } = setup(input);
      await rejected(actor.prepare(visionRequest(input)), Code.InvalidState);
      expect(input).toEqual(before); expect(vision.startCount()).toBe(0); expect(vision.deliveries()).toEqual([]);
    }
  });

  it("加载期间及就绪后任务或设备改变均失效，恢复旧实体也不复活原会话", async () => {
    const base = await fixture();
    for (const changed of [{ ...base, task: { ...base.task, version: base.task.version + 1 } },
      { ...base, device: { ...base.device, version: base.device.version + 1 } },
      { ...base, task: { ...base.task, value: { ...base.task.value, progress_seq: base.task.value.progress_seq + 1 } } },
      { ...base, device: { ...base.device, value: { ...base.device.value, device_state_version: base.device.value.device_state_version! + 1 } } }]) {
      let current: TitrationVisionInput | null = base;
      const clock = new VisionTestClock(), vision = new SimulatedVisionPort({ clock, connection_id: visionConnectionId, load_delay_ms: 10 });
      const actor = session(base, vision, clock, () => current), request = visionRequest(base), pending = actor.prepare(request), failure = rejected(pending, Code.StaleContext);
      await flush(); current = changed; clock.advance(10); await failure;
      expect(actor.ready(visionBindingId)).toBeNull(); current = base; await rejected(actor.prepare(request), Code.StaleContext);
      expect(vision.deliveries()).toHaveLength(1); actor.release(visionBindingId);
      const readyPending = actor.prepare(request); await flush(); clock.advance(10); await readyPending; current = changed;
      expect(actor.ready(visionBindingId)).toBeNull(); expect(actor.status()).toMatchObject({ phase: Phase.Failed, code: Code.StaleContext });
      current = base; await rejected(actor.prepare(request), Code.StaleContext); actor.release(visionBindingId);
    }
  });

  it("连接断开或绑定替换使加载及已就绪结果失效，有其他空闲连接也不自动更换", async () => {
    const input = await fixture();
    for (const replaceBinding of [false, true]) {
      const clock = new VisionTestClock(), original = new SimulatedVisionPort({ clock, connection_id: visionConnectionId, load_delay_ms: 10 });
      const otherId = fixtureId(7440), other = new SimulatedVisionPort({ clock, connection_id: otherId }); let replaced = false;
      const vision: VisionPort = {
        connections: () => [...original.connections().map(value => replaced ? { connection_id: value.connection_id, state: VisionConnectionState.Occupied as const, binding_id: fixtureId(7441) } : value), ...other.connections()],
        waitForConnection: signal => other.waitForConnection(signal), release: binding => original.release(binding),
        deliver: (context, signal) => context.binding.connection_id === visionConnectionId ? original.deliver(context, signal) : other.deliver(context, signal),
      };
      const actor = session(input, vision, clock), request = visionRequest(input), pending = actor.prepare(request), failure = rejected(pending, Code.Unavailable);
      await flush(); if (replaceBinding) replaced = true; else original.disconnect(); clock.advance(10); await failure;
      expect(actor.ready(visionBindingId)).toBeNull(); expect(actor.status()).toMatchObject({ phase: Phase.Failed, code: Code.Unavailable });
      expect(other.startCount()).toBe(0); expect(other.deliveries()).toEqual([]); actor.release(visionBindingId);
      const readyClock = new VisionTestClock(), readyOriginal = new SimulatedVisionPort({ clock: readyClock, connection_id: visionConnectionId });
      let readyReplaced = false;
      const readyVision: VisionPort = {
        connections: () => [...readyOriginal.connections().map(value => readyReplaced ? { connection_id: value.connection_id,
          state: VisionConnectionState.Occupied as const, binding_id: fixtureId(7441) } : value), ...other.connections()],
        waitForConnection: signal => other.waitForConnection(signal), release: binding => readyOriginal.release(binding),
        deliver: (context, signal) => context.binding.connection_id === visionConnectionId ? readyOriginal.deliver(context, signal) : other.deliver(context, signal),
      };
      const readyActor = session(input, readyVision, readyClock); await readyActor.prepare(request);
      if (replaceBinding) readyReplaced = true; else readyOriginal.disconnect();
      expect(readyActor.ready(visionBindingId)).toBeNull(); await rejected(readyActor.prepare(request), Code.Unavailable);
      expect(readyOriginal.startCount()).toBe(0); expect(readyOriginal.deliveries()).toHaveLength(1); expect(other.deliveries()).toEqual([]);
    }
  });

  it("启动与加载共用100ms原截止点，重复prepare不续期，超时取消加载并隔离迟到结果", async () => {
    const input = await fixture(), { clock, vision, actor } = setup(input, { connected: false, start_delay_ms: 60, load_delay_ms: 60 }), request = visionRequest(input);
    const pending = actor.prepare(request), failure = rejected(pending, Code.Timeout); await flush();
    clock.advance(60); await flush(); expect(vision.deliveries()).toHaveLength(1);
    clock.advance(30); expect(actor.prepare(request)).toBe(pending); clock.advance(10); await failure;
    expect(clock.monotonicNow()).toBe(100); expect(clock.durations).toEqual([60, 100, 60]); expect(clock.pending()).toBe(0);
    expect(actor.status()).toMatchObject({ phase: Phase.Failed, code: Code.Timeout }); clock.advance(100); await flush();
    expect(actor.ready(visionBindingId)).toBeNull(); await rejected(actor.prepare(request), Code.Timeout); actor.release(visionBindingId);
    for (const create of [
      (lateClock: VisionTestClock) => new LateStartVisionPort({ clock: lateClock, connection_id: visionConnectionId, connected: false }),
      (lateClock: VisionTestClock) => new LateReadyVisionPort({ clock: lateClock, connection_id: visionConnectionId }),
    ]) {
      const lateClock = new VisionTestClock(), late = create(lateClock), lateActor = session(input, late, lateClock);
      const old = lateActor.prepare(request), timedOut = rejected(old, Code.Timeout); await flush();
      lateClock.advance(100); await timedOut; expect(lateActor.release(visionBindingId)).toBe(true);
      const fresh = await lateActor.prepare(visionRequest(input, fixtureId(7450))); late.held.resolve(); await flush();
      expect(late.deliveries().filter(value => value.binding.binding_id === visionBindingId)).toHaveLength(late instanceof LateStartVisionPort ? 0 : 1);
      expect(late.deliveries().filter(value => value.binding.binding_id === fixtureId(7450))).toHaveLength(1);
      expect(lateActor.ready(fixtureId(7450))).toBe(fresh); expect(lateActor.ready(visionBindingId)).toBeNull();
    }
  });

  it("显式释放取消等待并隔离迟到启动和就绪，旧ID不能取消新会话", async () => {
    const input = await fixture(), before = structuredClone(input);
    for (const create of [
      (clock: VisionTestClock) => new LateStartVisionPort({ clock, connection_id: visionConnectionId, connected: false }),
      (clock: VisionTestClock) => new LateReadyVisionPort({ clock, connection_id: visionConnectionId }),
    ]) {
      const clock = new VisionTestClock(), vision = create(clock), actor = session(input, vision, clock), request = visionRequest(input);
      const pending = actor.prepare(request), cancelled = rejected(pending, Code.Cancelled); await flush();
      expect(actor.release(fixtureId(7499))).toBe(false); expect(actor.release(visionBindingId)).toBe(true); await cancelled;
      expect(actor.status()).toEqual({ phase: null, binding: null, code: null }); expect(clock.pending()).toBe(0);
      const newId = fixtureId(7451), freshPending = actor.prepare(visionRequest(input, newId)); await flush();
      expect(actor.release(visionBindingId)).toBe(false); vision.held.resolve(); const fresh = await freshPending; await flush();
      expect(actor.ready(newId)).toBe(fresh); expect(actor.ready(visionBindingId)).toBeNull();
      expect(vision.deliveries().filter(value => value.binding.binding_id === newId)).toHaveLength(1);
      expect(actor.status()).toEqual({ phase: Phase.Ready, binding: fresh.binding, code: null }); expect(input).toEqual(before);
    }
  });
});
