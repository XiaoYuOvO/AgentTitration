import { expect, it } from "vitest";
import { visionSyringeSpeed, flowPerDegreePerSecond } from "../../src/domain/syringe-speed.js";
import { createSimulationSnapshot } from "../../src/infrastructure/simulation/snapshot-fixture.js";

it("按现用体积标定和每度脉冲数换算，取整、限幅后按同一标度回算", () => {
  const base = createSimulationSnapshot(), profile = base.resource_profiles.SYRINGE;
  const calibration = { ...base.calibrations.SYRINGE, reference_nl: "1000000", reference_steps: "60000" };
  const fixed = { ...base, calibrations: { ...base.calibrations, SYRINGE: calibration },
    resource_profiles: { ...base.resource_profiles, SYRINGE: { ...profile, min_speed: 1, max_speed: 7200, speed_raw: 10 } } };
  expect(visionSyringeSpeed(fixed, 1)).toBe(56);
  expect(visionSyringeSpeed(fixed, 0.1)).toBe(36);
  expect(visionSyringeSpeed(fixed)).toBe(36);
  expect(visionSyringeSpeed(fixed, 1000)).toBe(7200);
  const motor = { ...calibration, motor: { step_angle_deg: 0.9, microsteps: 8 } };
  expect(visionSyringeSpeed({ ...fixed, calibrations: { ...fixed.calibrations, SYRINGE: motor } }, 1)).toBe(113);
  const measured = { ...motor, steps_per_sec_per_raw: { numerator: "25", denominator: "2" } };
  const calibrated = { ...fixed, calibrations: { ...fixed.calibrations, SYRINGE: measured } };
  expect(visionSyringeSpeed(calibrated, 1)).toBe(80);
  const limited = { ...calibrated, resource_profiles: { ...fixed.resource_profiles, SYRINGE: { ...profile, max_speed: 60 } } };
  expect(visionSyringeSpeed(limited, 1)).toBe(60);
  expect(60 * flowPerDegreePerSecond(measured)).toBeCloseTo(0.75);
  expect(visionSyringeSpeed({ ...limited, resource_profiles: { ...fixed.resource_profiles, SYRINGE: { ...profile, max_speed: 35 } } }, 1)).toBeNull();
});
