import { randomUUID, createHash } from "node:crypto";
import { statSync, writeFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { join } from "node:path";

const [runtime, volume, scenario = "complete"] = process.argv.slice(2);
if (!["complete", "wait-for-ready", "brake-and-continue", "brake-before-dispatch", "stop-and-continue", "multiple-endpoints", "natural-during-segment",
  "unavailable-and-resume", "revise-budget-and-resume", "disconnect-before-dose", "disconnect-during-dose", "wait-for-window-control"].includes(scenario)) throw new Error("Invalid simulator scenario.");
const discovery = JSON.parse(await readFile(join(runtime, "discovery/service.json"), "utf8"));
const { entries } = JSON.parse(await readFile(join(runtime, "credentials/access.json"), "utf8"));
const { timeouts } = JSON.parse(await readFile(join(runtime, "config/service.json"), "utf8"));
if (discovery.host !== "127.0.0.1" || entries.vision.status !== "active") throw new Error("Invalid simulator connection configuration.");
const { service_instance_id, port } = discovery;
const socket = new WebSocket(`ws://127.0.0.1:${port}/v1/events`, { headers: { Authorization: `Bearer ${entries.vision.token}` } });
let stream_id, heartbeat, seq = 0, completed = false, brakeTarget, brakeComplete = false;
let firstWindow, staleRequest, readinessAttempts = 0;
let stoppedOperation, controlRequest, endpointStrategies, confirmedStrategies = 0, staleRejected = false;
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
let reported = 0, resultFrame, resultWindow, firstReceipt;
let artifactDirectory, artifactFrame, artifactReceipt, invalidArtifactId;
const events = Object.freeze({
  context({ binding, project, artifact_directory }) {
    const expected = `artifacts/tasks/${binding.task_id.toLowerCase()}/${binding.action_id.toLowerCase()}`;
    if (artifact_directory !== expected || !statSync(join(runtime, expected)).isDirectory()) throw new Error("Missing assigned artifact directory.");
    const { vision_project_id, vision_project_version, project_hash } = binding;
    if (project.content_hash !== project_hash) throw new Error("Fixed project hash mismatch.");
    if (scenario === "multiple-endpoints") {
      artifactDirectory = join(runtime, expected);
      endpointStrategies = project.content.end_points;
      if (endpointStrategies.length !== 2 || endpointStrategies[0].name === endpointStrategies[1].name) throw new Error("Two distinct strategies required.");
    }
    const ready = () => request("vision_ready", binding, { vision_project_id, vision_project_version, project_hash, camera_ready: true, model_ready: true });
    if (scenario === "wait-for-ready") {
      if (++readinessAttempts === 1) return;
      process.once("message", message => {
        if (message !== "confirm_vision") throw new Error("Expected permission for vision readiness.");
        ready();
      });
      process.send?.("awaiting_vision");
    } else ready();
  },
  mechanical_ready(window) {
    const { binding, dose_epoch, used_steps, budget_nl, reserved_steps } = window;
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
    if (controlRequest && !completed && scenario === "unavailable-and-resume") {
      if (used_steps !== "40000" || binding.binding_id === firstWindow.binding.binding_id || dose_epoch === firstWindow.dose_epoch) {
        throw new Error("Expected confirmed segment and renewed vision binding.");
      }
    }
    let volume_ml = Number(volume);
    if (scenario === "multiple-endpoints") {
      if (used_steps !== String(40000 * confirmedStrategies) || budget_nl !== "5000000" || reserved_steps !== "0") {
        throw new Error("Expected both endpoint strategies to use one action budget.");
      }
      if (confirmedStrategies > reported) {
        const endpoint = endpointStrategies[reported], time = new Date().toISOString();
        const { binding_id, vision_session_id, plan_revision, vision_project_id, vision_project_version, project_hash } = binding;
        resultFrame = { type: "request", operation: "vision_result", request_id: randomUUID(),
          payload: { binding_id, vision_session_id, plan_revision, vision_project_id, vision_project_version, project_hash, progress_seq: window.progress_seq,
            result: { endpoint_index: reported, model_id: endpoint.model_id, label_id: endpoint.end_point_label_id, started_at: time, ended_at: time,
              outcome: "completed", error_message: null, target_flow_ml_min: 0, concentration_mol_l: null,
              samples: [{ label_id: endpoint.end_point_label_id, probability: 0.99, observed_at: time }] } } };
        resultWindow = window;
        send(resultFrame);
        return;
      }
      if (confirmedStrategies === endpointStrategies.length) {
        controlRequest = request("vision_completed", binding, { reason: "all_endpoints_completed" });
        staleRequest = request("titration_segment", binding, { dose_epoch, logical_operation_id: randomUUID(), volume_ml: 1 });
        return;
      }
      confirmedStrategies++;
      volume_ml = 1;
    }
    if (scenario === "brake-and-continue" || scenario === "stop-and-continue") volume_ml = (volume_ml * 1e6 - Number(used_steps) * 25) / 1e6;
    if (scenario === "stop-and-continue" && stoppedOperation) {
      staleRequest = request("titration_segment", binding, { dose_epoch, logical_operation_id: stoppedOperation, volume_ml });
    }
    if (scenario === "unavailable-and-resume") {
      if (!firstWindow) firstWindow = { binding, dose_epoch };
      volume_ml = controlRequest ? Number(volume) - 1 : 1;
    }
    if (scenario === "revise-budget-and-resume" && binding.plan_revision > 1) volume_ml = 0.5;
    const targetFlow = scenario === "multiple-endpoints" ? { target_flow_ml_min: [0.9, 1.8][confirmedStrategies - 1] } : {};
    const request_id = request("titration_segment", binding, { dose_epoch, logical_operation_id: randomUUID(), volume_ml, ...targetFlow });
    if (scenario === "brake-before-dispatch" && !brakeTarget) {
      brakeTarget = request_id;
      request("brake_segment", binding, { dose_epoch, target_request_id: request_id });
    }
  },
  segment_registered({ binding, dose_epoch, request_id, logical_operation_id }) {
    if (scenario === "natural-during-segment" && !controlRequest) {
      controlRequest = request("vision_completed", binding, { reason: "all_endpoints_completed" });
      return;
    }
    if (scenario === "unavailable-and-resume" && !controlRequest) {
      controlRequest = request("vision_unavailable", binding, { reason: "camera_error", details: "模拟相机故障" });
      staleRequest = request("titration_segment", binding, { dose_epoch, logical_operation_id: randomUUID(), volume_ml: 1 });
      return;
    }
    if (scenario === "stop-and-continue" && !brakeTarget) {
      brakeTarget = request_id;
      stoppedOperation = logical_operation_id;
      request("stop_titration_run", binding, { dose_epoch, target_request_id: request_id, logical_operation_id });
      return;
    }
    if (scenario !== "brake-and-continue" || brakeTarget) return;
    brakeTarget = request_id;
    request("brake_segment", binding, { dose_epoch, target_request_id: request_id });
  },
  segment_completed({ next_window }) {
    if (next_window) events.mechanical_ready(next_window);
  },
  vision_result_recorded({ request_id, progress_seq, event_id }) {
    if (request_id !== resultFrame.request_id || progress_seq !== resultWindow.progress_seq || !event_id) throw new Error("Invalid result receipt.");
    if (!firstReceipt) { firstReceipt = event_id; send(resultFrame); return; }
    if (firstReceipt !== event_id) throw new Error("Result retry created a second event.");
    firstReceipt = undefined;
    reported++;
    if (reported === endpointStrategies.length) {
      const { result, progress_seq, ...scope } = resultFrame.payload;
      artifactFrame = { type: "request", operation: "vision_artifact", request_id: randomUUID(), payload: {
        ...scope, artifact: { artifact_id: randomUUID(), kind: "json", status: "writing", size_bytes: null, hash: null } } };
      send(artifactFrame);
      return;
    }
    events.mechanical_ready(resultWindow);
  },
  vision_artifact_recorded({ request_id, artifact_id, event_id }) {
    const artifact = artifactFrame.payload.artifact;
    if (!event_id || artifact_id !== artifact.artifact_id || request_id !== artifactFrame.request_id) throw new Error("Invalid artifact receipt.");
    if (artifact.status === "missing") { events.mechanical_ready(resultWindow); return; }
    if (artifact.status === "writing") {
      const bytes = Buffer.from(JSON.stringify(Array(24_000).fill(resultFrame.payload.result.samples[0])));
      writeFileSync(join(artifactDirectory, artifact_id + ".json"), bytes, { flag: "wx" });
      Object.assign(artifact, { status: "complete", size_bytes: bytes.length, hash: createHash("sha256").update(bytes).digest("hex") });
      artifactFrame.request_id = randomUUID();
      invalidArtifactId = randomUUID();
      send({ ...artifactFrame, request_id: invalidArtifactId, payload: { ...artifactFrame.payload, artifact: { ...artifact, hash: "0".repeat(64) } } });
      return;
    }
    if (!artifactReceipt) { artifactReceipt = event_id; send(artifactFrame); return; }
    if (event_id !== artifactReceipt) throw new Error("Duplicate artifact receipt.");
    artifactFrame.request_id = randomUUID();
    artifactFrame.payload.artifact = { artifact_id: randomUUID(), kind: "video", status: "missing", size_bytes: null, hash: null };
    send(artifactFrame);
  },
  vision_control_recorded({ request_id, progress_seq, event_id }) {
    if (request_id !== controlRequest || !event_id || !Number.isInteger(progress_seq)) throw new Error("Invalid vision control acknowledgment.");
    process.send?.({ vision_control_recorded: event_id });
    completed = scenario !== "unavailable-and-resume";
  },
  brake_completed({ target_request_id, confirmed_steps, event_id }) {
    const countMatches = scenario === "brake-before-dispatch" ? confirmed_steps === 0 : confirmed_steps <= 0 && confirmed_steps > -200000;
    if (target_request_id !== brakeTarget || !event_id || !countMatches) {
      throw new Error("Unexpected brake completion.");
    }
    brakeComplete = true;
  },
  final_review_required({ binding, final_review_id }) {
    if (scenario === "multiple-endpoints" || scenario === "natural-during-segment" || (staleRequest && !staleRejected)) throw new Error("Expected vision boundary control.");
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
    if (invalidArtifactId && frame.data.request_id === invalidArtifactId && frame.data.error.code === "PRECONDITION_FAILED") {
      invalidArtifactId = undefined;
      send(artifactFrame);
      return;
    }
    if (staleRequest && frame.data.request_id === staleRequest && !frame.data.request_registered && frame.data.error.code === "PRECONDITION_FAILED") {
      staleRejected = true;
      process.send?.("stale_dose_rejected");
      return;
    }
    throw new Error(`Vision request rejected: ${frame.data.error.code}.`);
  }
});
socket.addEventListener("error", () => { throw new Error("Vision connection failed."); });
socket.addEventListener("close", () => { clearInterval(heartbeat); process.exitCode = completed && (!staleRequest || staleRejected) ? 0 : 1; });
