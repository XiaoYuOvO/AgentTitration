import { useEffect, useState } from "react";
import { Value } from "@sinclair/typebox/value";
import { CameraDirectorySchema, CameraFrameSchema, CameraState, CameraViewSchema, type CameraView } from "../../../contracts/src/usb-camera.js";
import { JsonValueSchema, RequestStatus } from "../../../contracts/src/runtime.js";
import { RequestRecordSchema } from "../../../contracts/src/service-requests.js";
import { responseBody, type PanelProps } from "./response.js";

const labels = {
  [CameraState.Ready]: "cameraReady", [CameraState.Busy]: "cameraBusy",
  [CameraState.Offline]: "cameraOffline", [CameraState.Unavailable]: "unavailable",
} as const;

export function CameraPanel({ lab, t }: PanelProps) {
  const [rows, setRows] = useState<CameraView[]>([]);
  const [instance, setInstance] = useState("");
  const [selected, setSelected] = useState("");
  const [refresh, setRefresh] = useState(0);
  const [error, setError] = useState("");
  const [pending, setPending] = useState(false);
  const row = rows.find(entry => entry.camera_id === selected);

  useEffect(() => {
    let current = true;
    async function load() {
      try {
        const body = responseBody(await lab.listCameras({}), t);
        if (!Value.Check(CameraDirectorySchema, body.data)) throw new Error(t("invalid"));
        if (current) { setRows(body.data.items); setInstance(body.service_instance_id); setError(""); }
      } catch (cause) { if (current) setError(cause instanceof Error ? cause.message : t("unavailable")); }
    }
    void load();
    return () => { current = false; };
  }, [lab, refresh, t]);

  async function save(name: string, agent_visible: boolean) {
    if (!row || pending) return;
    setPending(true);
    setError("");
    try {
      const body = responseBody(await lab.saveCamera({ camera_id: row.camera_id, name, agent_visible,
        expected_version: row.version, service_instance_id: instance }), t);
      const receipt = body.data;
      if (!Value.Check(RequestRecordSchema, [JsonValueSchema], receipt)) throw new Error(t("invalid"));
      if (receipt.status !== RequestStatus.Succeeded) throw new Error(receipt.error?.message ?? t("unavailable"));
      const saved = receipt.result;
      if (!Value.Check(CameraViewSchema, saved)) throw new Error(t("invalid"));
      setRows(current => current.map(entry => entry.camera_id === saved.camera_id ? saved : entry));
    } catch (cause) { setError(cause instanceof Error ? cause.message : t("unavailable")); }
    finally { setPending(false); }
  }

  return <section><header><h1>{t("cameraSettings")}</h1>
    <button type="button" onClick={() => setRefresh(value => value + 1)}>{t("refresh")}</button></header>
    {error && <p role="alert">{error}</p>}
    {rows.length ? <label>{t("cameraSettings")}<select value={selected} onChange={event => setSelected(event.target.value)}>
      <option value="">{t("selectCamera")}</option>
      {rows.map(entry => <option key={entry.camera_id} value={entry.camera_id}>{entry.name} · {t(labels[entry.state])} · {entry.camera_id.slice(0, 8)}</option>)}
    </select></label> : <p>{t("noCameras")}</p>}
    {row && <><form key={row.camera_id + ":" + row.version} onSubmit={event => {
      event.preventDefault();
      const input = new FormData(event.currentTarget);
      void save(String(input.get("name")), input.has("agent_visible"));
    }}>
      <code>{row.camera_id}</code>
      <label>{t("cameraName")}<input name="name" required maxLength={256} defaultValue={row.name}/></label>
      <label><input name="agent_visible" type="checkbox" defaultChecked={row.agent_visible}/>{t("cameraAgent")}</label>
      <button type="submit" disabled={pending}>{t("confirm")}</button>
    </form><CameraPreview key={row.camera_id} lab={lab} t={t} id={row.camera_id} instance={instance}/></>}
  </section>;
}

function CameraPreview({ lab, t, id, instance }: PanelProps & { id: string; instance: string }) {
  const [image, setImage] = useState("");
  const [status, setStatus] = useState("");
  useEffect(() => {
    let current = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    async function tick() {
      try {
        const body = responseBody(await lab.cameraFrame({ camera_id: id }), t);
        if (body.service_instance_id !== instance) throw new Error(t("instanceChanged"));
        if (!Value.Check(CameraFrameSchema, body.data)) throw new Error(t("invalid"));
        if (current) {
          setImage("data:image/jpeg;base64," + body.data.jpeg_base64);
          setStatus("");
        }
      } catch (cause) {
        if (current) { setImage(""); setStatus(cause instanceof Error ? cause.message : t("unavailable")); }
      } finally { if (current) timer = setTimeout(() => void tick(), 500); }
    }
    void tick();
    return () => { current = false; clearTimeout(timer); };
  }, [id, instance, lab, t]);
  return image ? <figure><img alt={t("cameraPreview")} src={image} style={{ maxWidth: "100%", maxHeight: "60vh" }}/></figure>
    : <p role="status">{status || t("cameraWaiting")}</p>;
}
