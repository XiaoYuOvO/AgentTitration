import { createHash, randomUUID } from "node:crypto";
import { ActionType } from "../../../contracts/src/plan.js";
import { JournalEventType } from "../../../contracts/src/journal-schema.js";
import { WriteStatus } from "../../../contracts/src/journal.js";
import { TaskCommitOperation } from "../../../contracts/src/task-commit.js";
import { StateCertainty } from "../../../contracts/src/physical-state.js";
import { AddDriver } from "../../src/application/tasks/transfer/add-driver.js";
import type { AddExecutionRequest } from "../../src/application/tasks/transfer/add-execution.js";
import { canonicalJson } from "../../src/infrastructure/persistence/canonical-json.js";
import { volumeMlToNl } from "../../src/domain/numeric.js";
import { createAddInspectionInput, nonemptyInspection } from "./add-inspection.js";
import { createActionContext, fixtureId } from "./action-context.js";
import { waterPositionRuntime } from "./water-position-runtime.js";
import { addDriverHeartbeat } from "./add-driver-heartbeat.js";

type Configuration = Readonly<{ skip?: boolean; post_count?: number; pre_count?: number; following_wait?: boolean; partial_stock?: boolean; nonempty?: boolean; unknown_contents?: boolean; volume_ml?: number; capacity_nl?: string }>;
export async function addDriverRuntime(configuration: Configuration = {}) {
  const base = configuration.nonempty ? nonemptyInspection() : createAddInspectionInput(configuration.skip ?? true), { content_hash: _hash, ...snapshot } = base.task.value.snapshot;
  const clean = { aspirate: { delta_steps: 10000, speed_raw: 900 }, syringe_dispense: { delta_steps: -10000, speed_raw: 777 },
    water_dispense: { delta_steps: 7000, speed_raw: 888 }, valve_settle_ms: 0, before_dispense_wait_ms: 500 };
  const transfer = snapshot.actions.transfer_valve; if (!transfer) throw new Error("Transfer valve fixture required.");
  const content = { ...snapshot, actions: { ...snapshot.actions, syringe_capacity_nl: configuration.capacity_nl ?? snapshot.actions.syringe_capacity_nl, transfer_valve: { ...transfer, settle_ms: 0 },
    pre_clean: { ...snapshot.actions.pre_clean, ...clean, cycles: configuration.pre_count ?? snapshot.actions.pre_clean.cycles }, post_clean: { ...snapshot.actions.post_clean, ...clean } } };
  const actions = base.task.value.plan.move_list.map(action => action.action === ActionType.Add ? { ...action, volume_ml: configuration.volume_ml ?? action.volume_ml, post_clean_count: configuration.post_count ?? 0 } : action);
  const task = { ...base.task, value: { ...base.task.value,
    budgets: base.task.value.budgets.map(budget => ({ ...budget, budget_nl: volumeMlToNl(configuration.volume_ml ?? 0.0025).toString() })), action_ids: configuration.following_wait ? [...base.task.value.action_ids, randomUUID()] : base.task.value.action_ids,
    plan: { ...base.task.value.plan, move_list: configuration.following_wait ? [...actions, { action: ActionType.Wait, seconds: 1 } as const] : actions },
    snapshot: { ...content, content_hash: createHash("sha256").update(canonicalJson(content)).digest("hex") } } };
  const unknown = createActionContext().device.value.liquid_path.syringe_contents;
  if (unknown.knowledge !== StateCertainty.Unknown) throw new Error("Unknown fixture required.");
  const device: typeof base.device = configuration.unknown_contents ? { ...base.device, value: { ...base.device.value, liquid_path: { ...base.device.value.liquid_path,
    knowledge: StateCertainty.Unknown, syringe_contents: unknown } } } : base.device;
  const inventories = base.inventories.map(entry => { if (!configuration.partial_stock || entry.entity_id !== fixtureId(41)) return entry;
    if (entry.value.knowledge !== StateCertainty.Known) throw new Error("Known source required.");
    return { ...entry, value: { ...entry.value, remaining: { numerator: "1250", denominator: "1" } } }; });
  const env = await waterPositionRuntime(true, { prepare_valve: !configuration.unknown_contents, syringe_position: 0, water_position: 0, device_only: true }, { ...base, task, device, inventories });
  try {
    const accepted = await env.writer.commit({ event_type: JournalEventType.TaskAccepted, commit_id: randomUUID(), correlation: { task_id: task.entity_id, operation_id: randomUUID() },
      input_event_ids: [], settlement_keys: [], payload: { operation: TaskCommitOperation.Accept, phase: null, action_result: null, submitted_plan: task.value.plan },
      changes: [{ entity_kind: task.entity_kind, entity_id: task.entity_id, expected_version: 0, replacement: task }] });
    if (accepted.status !== WriteStatus.Durable) throw new Error(`Acceptance failed: ${JSON.stringify(accepted)}`);
    let clock = env.options.now(); const options = { ...env.options, now: () => clock, next_id: randomUUID };
    const request: AddExecutionRequest = { task_id: task.entity_id, expected_task_version: task.value.task_version,
      identity: { action_id: task.value.action_ids[0]!, action_index: 0, node_id: randomUUID() }, correlation: { request_id: randomUUID() } };
    const heartbeat = addDriverHeartbeat(env);
    return { ...env, ...heartbeat, options, actor: new AddDriver(options), request, setTime: (now: number) => { clock = now; },
      currentRequest: (): AddExecutionRequest => ({ ...request, expected_task_version: env.current().task.value.task_version }) };
  } catch (error) { await env.port.close(); throw error; }
}
