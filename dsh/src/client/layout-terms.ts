export const fixtureZh = {
  holeRegister: "登记孔心", holeCapture: "采集当前孔心", holeSave: "确认并发布",
  holeInstructions: "先在校准页归零 X、Y 并抬针。选孔、点动对中后采集。载物台先采三个不共线的孔，试管架先采两个相距较远的孔。单行或单列采两孔，单孔采一孔。后续采集点用于校验。",
  holeNominal: "标称孔距", holeDeviation: "校验孔偏差", holePrevious: "当前 XY（mm）", holeCandidate: "候选 XY（mm）",
  holeUnreachable: "不可达", holeReachable: "行程内", holeRangePending: "行程待核对", holeMeasured: "实测孔心定位", holeConfigured: "布局登记定位", holeRetry: "按原请求复核", holeRequest: "待核对请求",
  editArrays: "编辑孔阵列", platform: "容器载物台", rack: "试管架", platformRows: "载物台 X 行数", platformColumns: "载物台 Y 列数",
  platformPitchX: "载物台 X 孔距（mm）", platformPitchY: "载物台 Y 孔距（mm）", platformRadius: "载物台孔半径（mm）",
  rackHoles: "试管孔数", rackPitch: "试管孔距（mm）", rackRadius: "试管孔半径（mm）",
  fixtureDefault: "现场初值 · 待保存", fixtureSaved: "已保存几何", fixtureAxes: "← Y 增大　·　X 增大 ↓", pitch: "圆心距", radius: "半径",
  geometryError: "请核对孔径、相邻圆心距与定位依据。",
  gridXY: "工作坐标", bindingsDetails: "全部已登记位置与固定液源", outline: "孔阵列外缘尺寸",
};
export const fixtureEn: Record<keyof typeof fixtureZh, string> = {
  holeRegister: "Register hole centers", holeCapture: "Capture current center", holeSave: "Confirm and publish",
  holeInstructions: "Home X and Y and raise Z on the Calibration page. Select a hole and jog to its center before capturing. Start with three non-collinear platform holes or two widely spaced rack holes. Single rows or columns use two holes. Use one sample for a single hole. Additional samples check the fit.",
  holeNominal: "Nominal pitch", holeDeviation: "Check-hole deviation", holePrevious: "Current XY (mm)", holeCandidate: "Candidate XY (mm)",
  holeUnreachable: "Out of range", holeReachable: "Within travel", holeRangePending: "Travel unverified", holeMeasured: "Measured hole centers", holeConfigured: "Registered layout", holeRetry: "Check original request", holeRequest: "Pending request",
  editArrays: "Edit hole geometry", platform: "Container platform", rack: "Tube rack", platformRows: "Platform X rows", platformColumns: "Platform Y columns",
  platformPitchX: "Platform X pitch (mm)", platformPitchY: "Platform Y pitch (mm)", platformRadius: "Platform hole radius (mm)",
  rackHoles: "Tube holes", rackPitch: "Tube pitch (mm)", rackRadius: "Tube hole radius (mm)",
  fixtureDefault: "Field defaults · unsaved", fixtureSaved: "Saved geometry", fixtureAxes: "← Increasing Y　·　Increasing X ↓", pitch: "Pitch", radius: "Radius",
  geometryError: "Check the hole diameter, pitch and positioning references.",
  gridXY: "Work coordinates", bindingsDetails: "All registered positions and fixed supplies", outline: "Hole array envelope",
};
