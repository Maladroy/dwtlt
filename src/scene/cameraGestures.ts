import type { OrbitControls } from 'three/addons/controls/OrbitControls.js';

export function trackCameraGestures(controls: OrbitControls, onAdjust: () => void) {
  let gestureActive = false;
  let manuallyAdjusted = false;
  let updatingFrame = false;

  const start = () => { gestureActive = true; };
  const end = () => { gestureActive = false; };
  const change = () => {
    if (!gestureActive || updatingFrame || manuallyAdjusted) return;
    manuallyAdjusted = true;
    onAdjust();
  };

  controls.addEventListener('start', start);
  controls.addEventListener('end', end);
  controls.addEventListener('change', change);

  return {
    hasManualCamera: () => gestureActive || manuallyAdjusted,
    resetManualCamera: () => { manuallyAdjusted = false; },
    updateFrame: () => {
      // OrbitControls also emits changes while applying automatic framing or damping.
      updatingFrame = true;
      controls.update();
      updatingFrame = false;
    },
    dispose: () => {
      controls.removeEventListener('start', start);
      controls.removeEventListener('end', end);
      controls.removeEventListener('change', change);
    },
  };
}