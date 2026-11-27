import type { ManagementDiagnostics, ManagementIncident } from "../../../contracts/src/management-incidents.js";

export interface ManagementDiagnosticsPort {
  record(incident: ManagementIncident): void;
  snapshot(): ManagementDiagnostics;
}
