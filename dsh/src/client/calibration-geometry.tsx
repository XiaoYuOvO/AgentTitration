import { useState } from "react";
import { DeviceMode } from "../../../contracts/src/simulation.js";
import type { CalibrationSettings, WorkbenchCalibrationView } from "../../../contracts/src/workbench-calibration.js";
import type { Translate } from "./locale.js";

function geometryInput(height: string, limit: string) {
  const bottom_tip_mm = height.trim() ? Number(height) : null, lateral_max_steps = Number(limit);
  const valid = (bottom_tip_mm === null || Number.isFinite(bottom_tip_mm)) && Boolean(limit.trim()) && Number.isSafeInteger(lateral_max_steps) && lateral_max_steps >= 0;
  return { bottom_tip_mm, lateral_max_steps, valid };
}

export function GeometryPanel({ data, locked, save, t }: { data: WorkbenchCalibrationView; locked: boolean;
  save(input: CalibrationSettings): void; t: Translate }) {
  const value = data.geometry, current = data.current_z_max_steps;
  const [height, setHeight] = useState(value.bottom_tip_mm === null ? "" : String(value.bottom_tip_mm));
  const [limit, setLimit] = useState(String(value.lateral_max_steps));
  const [confirmed, setConfirmed] = useState(false);
  const { bottom_tip_mm, lateral_max_steps, valid } = geometryInput(height, limit);
  const stale = data.mode === DeviceMode.PicoField && value.bottom_tip_mm !== null &&
    (value.bottom_reference_steps === undefined || value.bottom_reference_steps !== current);
  const measured = stale && confirmed && current !== undefined && bottom_tip_mm !== null;
  const changed = lateral_max_steps !== value.lateral_max_steps || bottom_tip_mm !== value.bottom_tip_mm || measured;
  const requiresConfirmation = stale && bottom_tip_mm !== null && bottom_tip_mm !== value.bottom_tip_mm;
  const ready = valid && changed && (!requiresConfirmation || measured);
  return <form className="at-cal-jog" onSubmit={event => {
    event.preventDefault();
    if (ready) save({ bottom_tip_mm, lateral_max_steps, expected_revision: value.revision, ...(measured && { confirmed_bottom_steps: current }) });
  }}><h2>{t("calGeometry")}</h2>
    <p>{t("calMeasuredBottom")} {value.bottom_reference_steps ?? "—"} · {t("calCurrentBottom")} {current ?? "—"}</p>
    <fieldset disabled={locked}><div className="at-cal-fields">
      <label>{t("calBottom")}<input type="number" step="any" value={height} onChange={event => setHeight(event.target.value)}/></label>
      <label>{t("calLateral")}<input type="number" required min="0" step="1" value={limit} onChange={event => setLimit(event.target.value)}/></label>
      {stale && <><p role="alert">{t("calStaleBottom")}</p><label><input type="checkbox" checked={confirmed}
        onChange={event => setConfirmed(event.target.checked)}/>{t("calConfirmBottom")}</label></>}
      <button type="submit" disabled={!ready}>{t("confirm")}</button>
    </div></fieldset>
  </form>;
}
