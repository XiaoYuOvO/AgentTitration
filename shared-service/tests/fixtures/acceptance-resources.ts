import { SpeedProviderType } from "../../../contracts/src/vision-project.js";
import { ConcentrationUnit } from "../../../contracts/src/task-acceptance-resources.js";
import { createHash } from "node:crypto";
import type { Static } from "@sinclair/typebox";
import { TaskAcceptanceResourcesSchema } from "../../../contracts/src/task-acceptance-resources.js";
import { createDefaultVisionRecording } from "../../../contracts/src/vision-project.js";
import { canonicalJson } from "../../src/infrastructure/persistence/canonical-json.js";

export const resourceIds = {
  project: "50000000-0000-0000-0000-000000000001",
  model: "5abcdef0-0000-0000-0000-000000000002",
  batch: "50000000-0000-0000-0000-000000000003",
  drug: "50000000-0000-0000-0000-000000000004",
};

export function createAcceptanceResourcesFixture(): Static<typeof TaskAcceptanceResourcesSchema> {
  const recording = createDefaultVisionRecording();
  const resources: Static<typeof TaskAcceptanceResourcesSchema> = {
    schema_version: 1,
    projects: [{
      vision_project_id: resourceIds.project, vision_project_version: 1, content_hash: "0".repeat(64),
      content: {
        schema_version: 1, name: "酸碱滴定", notes: null, concentration_basis: null,
        recording: { ...recording, recorder: { ...recording.recorder } },
        end_points: [{
          name: "终点", model_id: resourceIds.model, end_point_label_id: "after",
          end_point_threshold: 0.9, end_point_hold_seconds: 0.029,
          sample_name: "样品", sample_volume_ml: 1, titrator_name: "滴定剂",
          titrator_concentration_mol_l: 0.1, reaction_ratio: 1,
          speed_provider: {
            type: SpeedProviderType.Critical, params: {
              fast_speed_ml_min: 2, slow_speed_ml_min: 0.5,
              critical_label_id: "before", critical_threshold: 0.7, step_time_seconds: 2,
            },
          },
        }],
      },
    }],
    models: [{
      model_id: resourceIds.model, name: "颜色模型", model_type: "custom classifier",
      input_size: { width: 224, height: 128 },
      labels: [
        { label_id: "before", class_index: 0, name: "滴定前", color: "LightSlateGray" },
        { label_id: "after", class_index: 1, name: "滴定后", color: "#ff0000" },
      ],
    }],
    batches: [{
      schema_version: 1, batch_id: resourceIds.batch, version: 1,
      drug_id: resourceIds.drug, concentration: { value: 0.1, unit: ConcentrationUnit.MolL },
    }],
  };
  const project = resources.projects[0];
  if (project) project.content_hash = createHash("sha256").update(canonicalJson(project.content)).digest("hex");
  return resources;
}
