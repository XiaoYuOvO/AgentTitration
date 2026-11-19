import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { join } from "node:path";

const [runtime, volume, scenario = "complete"] = process.argv.slice(2);
if (!["complete", "brake-and-continue", "brake-before-dispatch", "revise-budget-and-resume", "disconnect-before-dose", "disconnect-during-dose", "wait-for-window-control"].includes(scenario)) throw new Error("Invalid simulator scenario.");
const discovery = JSON.parse(await readFile(join(runtime, "discovery/service.json"), "utf8"));
const { entries } = JSON.parse(await readFile(join(runtime, "credentials/access.json"), "utf8"));
const { timeouts } = JSON.parse(await readFile(join(runtime, "config/service.json"), "utf8"));
if (discovery.host !== "127.0.0.1" || entries.vision.status !== "active") throw new Error("Invalid simulator connection configuration.");
const { service_instance_id, port } = discovery;
const socket = new WebSocket(`ws://127.0.0.1:${port}/v1/events`, { headers: { Authorization: `Bearer ${entries.vision.token}` } });
let stream_id, heartbeat, seq = 0, completed = false, brakeTarget, brakeComplete = false;
let firstWindow, staleRequest;
if (scenario === "wait-for-window-control") process.once("message", message => {
  if (message !== "send_stale_dose" || !firstWindow) throw new Error("Expected a closed dose window.");
  const { binding, dose_epoch } = firstWindow;
  staleRequest = request("titration_segment", binding, { dose_epoch, logical_operation_id: randomUUID(), volume_ml: Number(volume) });
});
if (scenario === "disconnect-during-dose") process.once("message", message => {
  if (message !== "dose_registered") throw new Error("Expected dispense registration.");
  completed = true;
  socket.close();
});
const send = frame => socket.send(JSON.stringify({ ...frame, service_instance_id }));
function request(operation, binding, fields) {
  const { vision_session_id, plan_revision } = binding;
  const request_id = randomUUID();
  send({ type: "request", request_id, operation, payload: { vision_session_id, plan_revision, ...fields } });
  return request_id;
}
const events = Object.freeze({
  context({ binding, project }) {
    const { vision_project_id, vision_project_version, project_hash } = binding;
    if (project.content_hash !== project_hash) throw new Error("Fixed project hash mismatch.");
    request("vision_ready", binding, { vision_project_id, vision_project_version, project_hash, camera_ready: true, model_ready: true });
  },
  mechanical_ready({ binding, dose_epoch, used_steps }) {
    if (scenario === "disconnect-before-dose") {
      completed = true;
      socket.close();
      return;
    }
    if (scenario === "wait-for-window-control") {
      if (!firstWindow) {
        firstWindow = { binding, dose_epoch };
        process.send?.("dose_window_open");
        return;
      }
      if (dose_epoch === firstWindow.dose_epoch || binding.binding_id === firstWindow.binding.binding_id) throw new Error("Expected a fresh dose window and binding.");
    }
    if (brakeTarget && !brakeComplete) throw new Error("Next window preceded brake completion.");
    let volume_ml = Number(volume);
    if (scenario === "brake-and-continue") volume_ml = (volume_ml * 1e6 - Number(used_steps) * 25) / 1e6;
    if (scenario === "revise-budget-and-resume" && binding.plan_revision > 1) volume_ml = 0.5;
    const request_id = request("titration_segment", binding, { dose_epoch, logical_operation_id: randomUUID(), volume_ml });
    if (scenario === "brake-before-dispatch" && !brakeTarget) {
      brakeTarget = request_id;
      request("brake_segment", binding, { dose_epoch, target_request_id: request_id });
    }
  },
  segment_registered({ binding, dose_epoch, request_id }) {
    if (scenario !== "brake-and-continue" || brakeTarget) return;
    brakeTarget = request_id;
    request("brake_segment", binding, { dose_epoch, target_request_id: request_id });
  },
  brake_completed({ target_request_id, confirmed_steps, event_id }) {
    const countMatches = scenario === "brake-before-dispatch" ? confirmed_steps === 0 : confirmed_steps <= 0 && confirmed_steps > -200000;
    if (target_request_id !== brakeTarget || !event_id || !countMatches) {
      throw new Error("Unexpected brake completion.");
    }
    brakeComplete = true;
  },
  final_review_required({ binding, final_review_id }) {
    if (scenario === "revise-budget-and-resume" && binding.plan_revision === 1) {
      request("vision_needs_more", binding, { final_review_id });
      return;
    }
    request("vision_completed", binding, { final_review_id, reason: "all_endpoints_completed" });
    completed = true;
  },
});
socket.addEventListener("message", ({ data }) => {
  const frame = JSON.parse(data);
  if (frame.service_instance_id !== service_instance_id || frame.event_seq !== seq++ || (stream_id && frame.stream_id !== stream_id)) {
    throw new Error("Vision event stream changed.");
  }
  if (frame.type === "snapshot" && frame.event_seq === 0) {
    stream_id = frame.stream_id;
    heartbeat = setInterval(() => send({ type: "heartbeat", stream_id }), timeouts.vision_heartbeat_interval_ms);
    process.send?.("ready");
  } else if (frame.type === "event" && Object.hasOwn(events, frame.data.event)) {
    events[frame.data.event](frame.data.payload);
  } else if (frame.type === "error") {
    if (staleRequest && frame.data.request_id === staleRequest && !frame.data.request_registered && frame.data.error.code === "PRECONDITION_FAILED") {
      process.send?.("stale_dose_rejected");
      return;
    }
    throw new Error(`Vision request rejected: ${frame.data.error.code}.`);
  }
});
socket.addEventListener("error", () => { throw new Error("Vision connection failed."); });
socket.addEventListener("close", () => { clearInterval(heartbeat); process.exitCode = completed ? 0 : 1; });
