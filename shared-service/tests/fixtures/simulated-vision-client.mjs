import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { join } from "node:path";

const [runtime, volume, scenario = "complete"] = process.argv.slice(2);
if (!["complete", "disconnect-before-dose", "disconnect-during-dose"].includes(scenario)) throw new Error("Invalid simulator scenario.");
const discovery = JSON.parse(await readFile(join(runtime, "discovery/service.json"), "utf8"));
const { entries } = JSON.parse(await readFile(join(runtime, "credentials/access.json"), "utf8"));
const { timeouts } = JSON.parse(await readFile(join(runtime, "config/service.json"), "utf8"));
if (discovery.host !== "127.0.0.1" || entries.vision.status !== "active") throw new Error("Invalid simulator connection configuration.");
const { service_instance_id, port } = discovery;
const socket = new WebSocket(`ws://127.0.0.1:${port}/v1/events`, { headers: { Authorization: `Bearer ${entries.vision.token}` } });
let stream_id, heartbeat, seq = 0, completed = false;
if (scenario === "disconnect-during-dose") process.once("message", message => {
  if (message !== "dose_registered") throw new Error("Expected dispense registration.");
  completed = true;
  socket.close();
});
const send = frame => socket.send(JSON.stringify({ ...frame, service_instance_id }));
function request(operation, binding, fields) {
  const { vision_session_id, plan_revision } = binding;
  send({ type: "request", request_id: randomUUID(), operation, payload: { vision_session_id, plan_revision, ...fields } });
}
const events = Object.freeze({
  context({ binding, project }) {
    const { vision_project_id, vision_project_version, project_hash } = binding;
    if (project.content_hash !== project_hash) throw new Error("Fixed project hash mismatch.");
    request("vision_ready", binding, { vision_project_id, vision_project_version, project_hash, camera_ready: true, model_ready: true });
  },
  mechanical_ready({ binding, dose_epoch }) {
    if (scenario === "disconnect-before-dose") {
      completed = true;
      socket.close();
      return;
    }
    request("titration_segment", binding, { dose_epoch, logical_operation_id: randomUUID(), volume_ml: Number(volume) });
  },
  final_review_required({ binding, final_review_id }) {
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
    throw new Error(`Vision request rejected: ${frame.data.error.code}.`);
  }
});
socket.addEventListener("error", () => { throw new Error("Vision connection failed."); });
socket.addEventListener("close", () => { clearInterval(heartbeat); process.exitCode = completed ? 0 : 1; });
