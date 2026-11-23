import type { FastifyReply, FastifyRequest } from "fastify";
import { workbookMedia, LabWorkbookAuditSchema, LabWorkbookRequestSchema, type LabWorkbookAudit } from "../../../contracts/src/lab-data-import.js";
import { ApiErrorCode, type ApiError, type Principal } from "../../../contracts/src/runtime.js";
import { QueryStatus } from "../../../contracts/src/service-requests.js";
import { createValidator } from "../../../contracts/src/validation.js";
import type { NormalizedWorkbook, ServiceApplicationPort } from "../ports/requests.js";


const validatePreview = createValidator(LabWorkbookAuditSchema), validateCommit = createValidator(LabWorkbookRequestSchema);
type Context = { audit: LabWorkbookAudit; expectedExport?: string | undefined; request?: { service_instance_id: string; request_id: string }; locate?: NormalizedWorkbook["locate"] };
type Respond = (request: FastifyRequest, reply: FastifyReply, error: ApiError) => FastifyReply;

function decodeHeader(value: string | string[] | undefined): unknown {
  if (typeof value !== "string" || !/^[A-Za-z0-9_-]+$/.test(value)) return null;
  const bytes = Buffer.from(value, "base64url");
  if (bytes.toString("base64url") !== value) return null;
  try { return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes)); } catch { return null; }
}

function importContext(header: unknown, commit: boolean): Context | undefined {
  if (commit) {
    const checked = validateCommit(header);
    if (!checked.valid) return;
    const { service_instance_id, request_id, expected_export_id, ...audit } = checked.value;
    return { audit, expectedExport: expected_export_id?.toLowerCase(), request: { service_instance_id, request_id } };
  }
  const checked = validatePreview(header);
  return checked.valid ? { audit: checked.value } : undefined;
}

export class HttpWorkbookImport {
  private readonly contexts = new WeakMap<FastifyRequest, Context>();
  constructor(private readonly instance: string, private readonly application: ServiceApplicationPort,
    private readonly principal: (request: FastifyRequest) => Principal, private readonly error: Respond) {}
  header(commit: boolean) {
    return async (request: FastifyRequest, reply: FastifyReply) => {
      if (request.headers["content-type"]?.split(";")[0]?.trim().toLowerCase() !== workbookMedia) return;
      const context = importContext(decodeHeader(request.headers["x-at-import"]), commit);
      if (!context) return this.error(request, reply, { code: ApiErrorCode.InvalidRequest, message: "X-AT-Import 缺少有效的导入元数据。", details: null });
      this.contexts.set(request, context);
      if (context.request && context.request.service_instance_id.toLowerCase() !== this.instance.toLowerCase()) {
        return this.error(request, reply, { code: ApiErrorCode.InstanceMismatch, message: "服务实例已变更。", details: null });
      }
    };
  }
  requestId(request: FastifyRequest) { return this.contexts.get(request)?.request?.request_id; }
  locate(request: FastifyRequest, error: ApiError) { return this.contexts.get(request)?.locate?.(error) ?? error; }
  async normalize(request: FastifyRequest, reply: FastifyReply) {
    const context = this.contexts.get(request);
    if (!context) return;
    const decoded = await this.application.decodeLabWorkbook?.(this.principal(request), request.body as Buffer, context.audit, context.request?.request_id);
    if (!decoded) return this.error(request, reply, { code: ApiErrorCode.StorageUnavailable, message: "工作簿导入不可用。", details: null });
    if (decoded.status === QueryStatus.Rejected) return this.error(request, reply, decoded.error);
    const input = decoded.data.input;
    if (context.expectedExport && (!("document" in input) || input.document.export_id.toLowerCase() !== context.expectedExport)) {
      return this.error(request, reply, decoded.data.locate({ code: ApiErrorCode.PreconditionFailed, message: "工作簿与本次编辑的导出基线不符。", details: { path: "/document/export_id" } }));
    }
    context.locate = decoded.data.locate;
    request.body = { ...decoded.data.input, ...context.request };
  }
}
