import { ClientFailureCode } from "../../../shared-service/src/infrastructure/client/failure-code.js";
import type { Translate } from "./locale.js";

const connectionHints = new Map<string, Parameters<Translate>[0]>([
  [ClientFailureCode.DiscoveryUnavailable, "serviceNotFound"],
  [ClientFailureCode.TransportError, "serviceDisconnected"],
  [ClientFailureCode.Timeout, "serviceReadTimeout"],
]);

export function DirectoryReadError({ message, retry, t }: { message: string; retry(): void; t: Translate }) {
  const hint = connectionHints.get(message);
  return <div role="alert">
    {hint ? <><p>{t(hint)}</p><p><code>{message}</code></p></> : <p>{message}</p>}
    <button type="button" onClick={retry}>{t("retry")}</button>
  </div>;
}
