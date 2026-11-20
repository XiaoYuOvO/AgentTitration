export enum LocalServiceClientCode {
  DirectoryUnavailable = "DIRECTORY_UNAVAILABLE",
  CredentialsUnavailable = "CREDENTIALS_UNAVAILABLE",
  InvalidCredentials = "INVALID_CREDENTIALS",
  AuthInvalid = "AUTH_INVALID",
  InvalidResponse = "INVALID_RESPONSE",
}
import { CredentialStatus } from "../../../../contracts/src/runtime.js";
import { ClientPurpose } from "../../../../contracts/src/common.js";
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { join, resolve, win32 } from "node:path";
import { CredentialsSchema } from "../../../../contracts/src/runtime.js";
import { ServiceResponseSchema } from "../../../../contracts/src/service-http.js";
import { createValidator } from "../../../../contracts/src/validation.js";
import { createRuntimeWin32Api } from "../platform/win32-runtime.js";
import { readDiscovery, DiscoveryFailureCode } from "./discovery.js";
import { AuthenticatedHttpClient } from "./http-client.js";
import { decodeUtf8Json } from "./utf8-json.js";

export class LocalServiceClientError extends Error {
  constructor(readonly code: LocalServiceClientCode | DiscoveryFailureCode) {
    super(code);
    this.name = "LocalServiceClientError";
  }
}

const validateCredentials = createValidator(CredentialsSchema);

export async function createLocalServiceClient(runtime: string, purpose: ClientPurpose = ClientPurpose.Management) {
  const runtime_directory = resolve(runtime);
  const expected_identity = (() => {
    try {
      const api = createRuntimeWin32Api();
      const directory = api.openDirectory(win32.toNamespacedPath(runtime_directory));
      try { return api.inspectDirectory(directory).identity; }
      finally { api.close(directory); }
    } catch { throw new LocalServiceClientError(LocalServiceClientCode.DirectoryUnavailable); }
  })();
  const found = await readDiscovery({ runtime_directory, expected_identity });
  if (!found.ok) throw new LocalServiceClientError(found.code);
  let bytes: Buffer;
  try { bytes = await readFile(join(runtime_directory, "credentials", "access.json")); }
  catch { throw new LocalServiceClientError(LocalServiceClientCode.CredentialsUnavailable); }
  let input: unknown;
  try { input = decodeUtf8Json(bytes); }
  catch { throw new LocalServiceClientError(LocalServiceClientCode.InvalidCredentials); }
  const checked = validateCredentials(input);
  if (!checked.valid) throw new LocalServiceClientError(LocalServiceClientCode.InvalidCredentials);
  const credential = checked.value.entries[purpose];
  if (credential.status !== CredentialStatus.Active) throw new LocalServiceClientError(LocalServiceClientCode.AuthInvalid);
  const client = new AuthenticatedHttpClient({
    runtime_directory, expected_identity, discovery: found.discovery,
    credential: { purpose, token: credential.token }, session_id: randomUUID(),
    service_schema: ServiceResponseSchema,
    read_service_identity: (response) => {
      if (!response.data) throw new LocalServiceClientError(LocalServiceClientCode.InvalidResponse);
      return response.data.runtime_identity;
    },
  });
  return { client, service_instance_id: found.discovery.service_instance_id, runtime_identity: expected_identity };
}
