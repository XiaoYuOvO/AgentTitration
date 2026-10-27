import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { join, resolve, win32 } from "node:path";
import { CredentialsSchema } from "../../../../contracts/src/runtime.js";
import { ServiceResponseSchema } from "../../../../contracts/src/service-http.js";
import { createValidator } from "../../../../contracts/src/validation.js";
import { createRuntimeWin32Api } from "../platform/win32-runtime.js";
import { readDiscovery } from "./discovery.js";
import { AuthenticatedHttpClient } from "./http-client.js";

export class LocalServiceClientError extends Error {
  constructor(readonly code: string) {
    super(code);
    this.name = "LocalServiceClientError";
  }
}

const validateCredentials = createValidator(CredentialsSchema);

export async function createLocalServiceClient(runtime: string) {
  const runtime_directory = resolve(runtime);
  const expected_identity = (() => {
    try {
      const api = createRuntimeWin32Api();
      const directory = api.openDirectory(win32.toNamespacedPath(runtime_directory));
      try { return api.inspectDirectory(directory).identity; }
      finally { api.close(directory); }
    } catch { throw new LocalServiceClientError("DIRECTORY_UNAVAILABLE"); }
  })();
  const found = await readDiscovery({ runtime_directory, expected_identity });
  if (!found.ok) throw new LocalServiceClientError(found.code);
  let bytes: Buffer;
  try { bytes = await readFile(join(runtime_directory, "credentials", "access.json")); }
  catch { throw new LocalServiceClientError("CREDENTIALS_UNAVAILABLE"); }
  let input: unknown;
  try { input = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes)); }
  catch { throw new LocalServiceClientError("INVALID_CREDENTIALS"); }
  const checked = validateCredentials(input);
  if (!checked.valid) throw new LocalServiceClientError("INVALID_CREDENTIALS");
  const credential = checked.value.entries.management;
  if (credential.status !== "active") throw new LocalServiceClientError("AUTH_INVALID");
  const client = new AuthenticatedHttpClient({
    runtime_directory, expected_identity, discovery: found.discovery,
    credential: { purpose: "management", token: credential.token }, session_id: randomUUID(),
    service_schema: ServiceResponseSchema,
    read_service_identity: (response) => {
      if (!response.data) throw new LocalServiceClientError("INVALID_RESPONSE");
      return response.data.runtime_identity;
    },
  });
  return { client, service_instance_id: found.discovery.service_instance_id };
}
