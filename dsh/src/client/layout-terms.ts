export const fixtureZh = {
  editArrays: "编辑孔阵列", platform: "容器载物台", rack: "试管架", platformRows: "载物台 X 行数", platformColumns: "载物台 Y 列数",
  platformPitchX: "载物台 X 孔距（mm）", platformPitchY: "载物台 Y 孔距（mm）", platformRadius: "载物台孔半径（mm）",
  rackHoles: "试管孔数", rackPitch: "试管孔距（mm）", rackRadius: "试管孔半径（mm）",
  referenceTitle: "登记定位依据", referenceX: "原 X 向量的实测孔距（mm）", referenceY: "原 Y 向量的实测孔距（mm）",
  anchorTube: "试管架锚点管号", yUnits: "沿管号递增的逻辑 Y 增量/mm", applyGrid: "应用候选网格", applyTube: "登记候选管位",
  fixtureDefault: "现场初值 · 待保存", fixtureSaved: "已保存几何", fixtureAxes: "← Y 增大　·　X 增大 ↓", pitch: "圆心距", radius: "半径",
  registeredXY: "已登记逻辑坐标", candidateXY: "候选逻辑坐标", pendingReference: "候选坐标待登记定位依据", geometryError: "请核对孔径、相邻圆心距与定位依据。",
  referenceHelp: "两个载物台孔距成对填写。试管架使用已登记的锚点管及带符号的 Y 换算值。",
  fieldWaste: "废液", fieldWater: "清水", gridXY: "当前网格逻辑坐标", bindingsDetails: "全部已登记位置与固定液源", outline: "孔阵列外缘尺寸",
};
export const fixtureEn: Record<keyof typeof fixtureZh, string> = {
  editArrays: "Edit hole geometry", platform: "Container platform", rack: "Tube rack", platformRows: "Platform X rows", platformColumns: "Platform Y columns",
  platformPitchX: "Platform X pitch (mm)", platformPitchY: "Platform Y pitch (mm)", platformRadius: "Platform hole radius (mm)",
  rackHoles: "Tube holes", rackPitch: "Tube pitch (mm)", rackRadius: "Tube hole radius (mm)",
  referenceTitle: "Set positioning references", referenceX: "Measured pitch of current X vector (mm)", referenceY: "Measured pitch of current Y vector (mm)",
  anchorTube: "Reference tube number", yUnits: "Signed Y units/mm toward increasing tube number", applyGrid: "Apply candidate grid", applyTube: "Register candidate tube",
  fixtureDefault: "Field defaults · unsaved", fixtureSaved: "Saved geometry", fixtureAxes: "← Increasing Y　·　Increasing X ↓", pitch: "Pitch", radius: "Radius",
  registeredXY: "Registered logic coordinates", candidateXY: "Candidate logic coordinates", pendingReference: "Set positioning references to calculate a candidate", geometryError: "Check the hole diameter, pitch and positioning references.",
  referenceHelp: "Enter both measured platform pitches together. For the rack, enter a registered reference tube and its signed Y scale.",
  fieldWaste: "Waste", fieldWater: "Water", gridXY: "Current grid coordinates", bindingsDetails: "All registered positions and fixed supplies", outline: "Hole array envelope",
};
