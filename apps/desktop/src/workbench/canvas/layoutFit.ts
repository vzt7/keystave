// A delayed layout fit is a camera request, separate from committing the solved layout.
// User gestures and newer reveals supersede it. Camera spring steps and morphs do not.
import { wb } from "../core/state.ts";

let cameraIntent = 0;

export function cancelPendingLayoutFit(): void {
  cameraIntent++;
}

export function guardLayoutFit(fit: () => void): () => void {
  const intent = cameraIntent;
  const stage = wb.activeStageMode;
  const view = wb.activeCanvasViewId;
  const preset = wb.activeViewPreset;
  const path = wb.SNAP?.active_file_path;
  const time = wb.SNAP?.scrubber_timestamp;
  const scope = wb.canvasScope;
  return () => {
    if (intent === cameraIntent && stage === wb.activeStageMode && view === wb.activeCanvasViewId &&
        preset === wb.activeViewPreset && scope === wb.canvasScope && wb.SNAP?.scene &&
        path === wb.SNAP.active_file_path && time === wb.SNAP.scrubber_timestamp) {
      fit();
    }
  };
}
