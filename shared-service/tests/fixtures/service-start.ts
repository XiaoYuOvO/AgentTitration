import { vi } from "vitest";
import { SupportedPlan } from "../../../contracts/src/service-requests.js";
import { ServiceApplication } from "../../src/application/service-application.js";
import type { ServiceApplicationOptions } from "../../src/application/service-application.js";
import { StartupDriver } from "../../src/application/tasks/actions/startup-driver.js";
import { serviceDropwiseRuntime } from "./service-dropwise.js";

export async function serviceStartRuntime() {
  const env = await serviceDropwiseRuntime();
  const factory = vi.fn<NonNullable<ServiceApplicationOptions["start_factory"]>>(candidate =>
    new StartupDriver({ ...env.deviceOptions, store: candidate.store }));
  const options: ServiceApplicationOptions = { ...env.options,
    supported_plans: [SupportedPlan.AllWait, SupportedPlan.SingleStart], start_factory: factory,
    hasTaskUnitRegistration: task => env.writer.hasTaskUnitRegistration(task) };
  const app = new ServiceApplication(options);
  const close = async () => { try { await app.drain(); } finally { await env.close(); } };
  return { ...env, options, factory, app, request: env.request, close };
}
