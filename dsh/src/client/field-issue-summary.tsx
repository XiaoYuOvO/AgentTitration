import { Type } from "@sinclair/typebox";
import { DispositionEvidence } from "./calibration-disposition.js";
import { FieldDispositionViewSchema, RebuildStep, RecoveryStage, type CalibrationCase } from "../../../contracts/src/calibration-disposition.js";
import { RunQueryKind } from "../plans/run-operation-inputs.js";
import type { Translate } from "./locale.js";
import type { PanelProps } from "./response.js";
import { useRunRead } from "./run-service.js";

const disposition = Type.Union([FieldDispositionViewSchema, Type.Null()]);
const stageLabel = {
  [RecoveryStage.FaultRecovery]: "calRecoverFault",
  [RecoveryStage.Observation]: "calIssueObserve", [RecoveryStage.Confirmation]: "calIssueGroup", [RecoveryStage.Rebuilding]: "calIssueRunning",
  [RecoveryStage.PumpAlignment]: "calIssueAlign", [RecoveryStage.Complete]: "calDone",
} satisfies Record<RecoveryStage, Parameters<Translate>[0]>;
function nextStep(incident: CalibrationCase, t: Translate) {
  const notes: string[] = [];
  if (incident.steps.some(step => step === RebuildStep.X || step === RebuildStep.Y || step === RebuildStep.Z)) notes.push(t("calIssueCheckAxes"));
  if (incident.steps.includes(RebuildStep.Pump)) notes.push(t("calIssueCheckPump"));
  const prompts = {
    [RecoveryStage.FaultRecovery]: t("calFaultGuide"),
    [RecoveryStage.Observation]: notes.join(" ") || t("calIssueCheckValve"), [RecoveryStage.Confirmation]: t("calProceed"),
    [RecoveryStage.Rebuilding]: t("calIssueWatch"), [RecoveryStage.PumpAlignment]: t("calIssueAlignStep"), [RecoveryStage.Complete]: t("calDone"),
  };
  return prompts[incident.stage];
}

type Props = PanelProps & { openCalibration(): void };
export function FieldIssueSummary({ lab, t, openCalibration }: Props) {
  const read = useRunRead({ lab, t }, { kind: RunQueryKind.CalibrationDisposition }, disposition, 5000);
  if (read.error) return <div className="at-condition" role="alert"><strong>{t("calReview")}</strong><p>{read.error}</p>
    <button type="button" onClick={read.refresh}>{t("retry")}</button></div>;
  const incident = read.data?.current_case;
  if (!incident && read.data?.stopped_mode) return <section className="at-condition"><h2>{t("calStoppedField")} · {read.data.stopped_mode}</h2>
    <p>{t("calStoppedGuide")}</p><button type="button" onClick={openCalibration}>{t("calObserveStop")}</button></section>;
  if (!incident || incident.stage === RecoveryStage.Complete) return null;
  const resources = { [RebuildStep.X]: "X", [RebuildStep.Y]: "Y", [RebuildStep.Z]: "Z", [RebuildStep.Pump]: t("calSyringe"), [RebuildStep.Valve]: t("calValve") };
  return <section className="at-condition"><h2>{t("calReview")}</h2>
    <p>{t("calOriginal")} · <code>{incident.original_request_id}</code></p>
    <DispositionEvidence incident={incident} t={t}/>
    <p>{t("calIssueScope")} · {incident.steps.map(step => resources[step]).join(" / ")}</p>
    <p>{t("calIssueStage")} · <strong>{t(stageLabel[incident.stage])}</strong></p>
    {incident.completed.length > 0 && <p>{t("calIssueDone")} · {incident.completed.map(item => resources[item.step]).join(" / ")}</p>}
    <p>{nextStep(incident, t)}</p>
    <button type="button" onClick={openCalibration}>{t("calibrationCases")}</button>
  </section>;
}
