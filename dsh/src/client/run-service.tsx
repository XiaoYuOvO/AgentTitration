import { useEffect, useRef, useState } from "react";
import type { Static, TSchema } from "@sinclair/typebox";
import { ClientPurpose } from "../../../contracts/src/common.js";
import { RequestRecordSchema } from "../../../contracts/src/service-requests.js";
import { RequestStatus } from "../../../contracts/src/runtime.js";
import { RunOperationSubmitSchema, RunQueryKind, type RunRead, type RunWrite } from "../plans/run-operation-inputs.js";
import { checkCatalog } from "./catalog-validation.js";
import { responseBody, type PanelProps } from "./response.js";

export function useRunRead<S extends TSchema>(props: PanelProps, input: RunRead | null, schema: S, pollMs = 0) {
  const key = JSON.stringify(input), [tick, setTick] = useState(0);
  const [state, setState] = useState<{ key: string; instance?: string; data?: Static<S>; error?: string }>();
  const refresh = () => setTick(value => value + 1);
  const { lab, t } = props;
  useEffect(() => {
    if (!input) return;
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    async function read(value: RunRead) {
      try {
        const reply = responseBody(await lab.runOperationQuery(value, controller.signal), t);
        if (!checkCatalog(schema, reply.data)) throw new Error(t("invalid"));
        if (!controller.signal.aborted) setState({ key, instance: reply.service_instance_id, data: reply.data });
      } catch (issue) { if (!controller.signal.aborted) setState({ key, error: String(issue) }); }
      if (pollMs && !controller.signal.aborted) timer = setTimeout(() => void read(value), pollMs);
    }
    void read(input);
    return () => { controller.abort(); clearTimeout(timer); };
  }, [key, lab, t, schema, tick, pollMs]);
  return { ...(state?.key === key && state), refresh };
}

export function useRunWrite({ lab, t }: PanelProps, refresh: () => void, scope: string) {
  const key = "at1.pending-disposition/" + scope;
  const [receipt, setReceipt] = useState(""), [error, setError] = useState(""), [busy, setBusy] = useState(false);
  const [pending, setPending] = useState<RunWrite | undefined>(() => {
    try {
      const value: unknown = JSON.parse(sessionStorage.getItem(key) ?? "null");
      return checkCatalog(RunOperationSubmitSchema, value) ? value : undefined;
    } catch { return undefined; }
  }), locked = useRef(false);
  function remember(input?: RunWrite) {
    setPending(input);
    try {
      if (input) sessionStorage.setItem(key, JSON.stringify(input));
      else sessionStorage.removeItem(key);
    } catch {}
  }
  async function perform(operation: RunWrite, lookup = false) {
    if (locked.current) return;
    locked.current = true; setBusy(true); setError(""); remember(operation);
    const { request_id, service_instance_id } = operation.body;
    try {
      const reply = lookup ? await lab.runOperationQuery({ kind: RunQueryKind.Receipt, purpose: ClientPurpose.Management, request_id })
        : await lab.runOperationSubmit(operation);
      if (reply.ok && reply.value.value.value?.request_registered === false && !lookup) remember();
      const body = responseBody(reply, t), record = body.data;
      if (!checkCatalog(RequestRecordSchema, record) || record.request_id !== request_id || record.service_instance_id !== service_instance_id)
        throw new Error(t("invalid"));
      setReceipt([record.status, request_id, record.error?.message].filter(Boolean).join(" · "));
      if (record.status === RequestStatus.Succeeded || record.status === RequestStatus.Failed) remember();
    } catch (issue) { setError(String(issue)); }
    finally { locked.current = false; setBusy(false); refresh(); }
  }
  const feedback = <div aria-live="polite">
    {receipt && <p>{t("runsReceipt")} · <code>{receipt}</code></p>}
    {error && <p role="alert">{error}</p>}
    {pending && <div className="at-tools"><code>{pending.body.request_id}</code>
      <button type="button" disabled={busy} onClick={() => void perform(pending, true)}>{t("runsRequestCheck")}</button>
      <button type="button" disabled={busy} onClick={() => void perform(pending)}>{t("runsRetry")}</button></div>}
  </div>;
  return { submit: (input: RunWrite) => void perform(input), locked: busy || !!pending, feedback };
}
