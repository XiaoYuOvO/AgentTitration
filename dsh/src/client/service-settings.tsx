import { useEffect, useState } from "react";
import { PublicServiceConfigSchema } from "../../../contracts/src/service-config.js";
import { checkCatalog } from "./catalog-validation.js";
import { confirmedRecord, responseBody, type PanelProps } from "./response.js";

export function ServiceSettings({ lab, t }: PanelProps) {
  const [reload, setReload] = useState(0), [busy, setBusy] = useState(false);
  const [state, setState] = useState<{ instance: string; revision: number; enabled: boolean; executable: boolean; directory: boolean }>();
  const [message, setMessage] = useState(""), [error, setError] = useState("");
  useEffect(() => {
    const controller = new AbortController();
    setState(undefined); setError("");
    lab.readServiceConfig({}, controller.signal).then(reply => {
      if (controller.signal.aborted) return;
      const body = responseBody(reply, t), data = body.data;
      if (!body.service_instance_id || !checkCatalog(PublicServiceConfigSchema, data)) throw new Error(t("invalid"));
      setState({ instance: body.service_instance_id, revision: data.config_revision, enabled: data.access.mcp_field_submit_enabled === true,
        executable: data.vision.executable_configured, directory: data.vision.working_directory_configured });
    }).catch(failure => { if (!controller.signal.aborted) setError(String(failure)); });
    return () => controller.abort();
  }, [lab, t, reload]);
  async function apply() {
    if (!state || busy) return;
    const id = crypto.randomUUID(); setBusy(true); setMessage(""); setError("");
    try {
      const result = await lab.reloadServiceConfig({ service_instance_id: state.instance, request_id: id, expected_config_revision: state.revision });
      confirmedRecord(responseBody(result, t), state.instance, id, t);
      setMessage(t("reloadSettings") + " · " + id); setReload(value => value + 1);
    } catch (failure) { setError(String(failure)); } finally { setBusy(false); }
  }
  return <section className="at-step"><h2>{t("serviceSettings")}</h2>
    {state && <p>{t("configRevision")} {state.revision} · {t("fieldPermission")} · {t(state.enabled ? "enabledSetting" : "disabledSetting")}</p>}
    {state && <p><code>config/service.json</code> · <code>vision.executable</code> {t(state.executable ? "configuredOption" : "missingOption")}
      {" · "}<code>vision.working_directory</code> {t(state.directory ? "configuredOption" : "missingOption")}</p>}
    <div className="at-tools"><button type="button" disabled={busy} onClick={() => setReload(value => value + 1)}>{t("refresh")}</button>
      <button type="button" disabled={!state || busy} onClick={() => void apply()}>{t("reloadSettings")}</button></div>
    {message && <p role="status">{message}</p>}{error && <p role="alert">{error}</p>}</section>;
}
