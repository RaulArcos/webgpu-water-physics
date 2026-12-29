/** Anything that calls back before each frame it draws. */
interface Drawing {
  onFrame(callback: () => void): () => void;
}

const indicator = document.querySelector<HTMLElement>('.loading');

export function showLoading(): void {
  if (indicator) indicator.hidden = false;
}

export function hideLoading(): void {
  if (indicator) indicator.hidden = true;
}

/** Hides it as soon as there is something else to see. */
export function hideLoadingOnceDrawn(drawing: Drawing): void {
  let hasDrawn = false;
  const stop = drawing.onFrame(() => {
    if (hasDrawn) {
      hideLoading();
      stop();
    }
    hasDrawn = true;
  });
}
