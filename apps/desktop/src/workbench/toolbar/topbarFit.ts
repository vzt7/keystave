// Follow leaves the header in Canvas. Refit when it moves, when labels change
// or when zoom changes the space on either side of the stage switcher.
export function wireTopbarFit() {
  const left = document.querySelector<HTMLElement>(".topbar-left");
  const right = document.querySelector<HTMLElement>(".topbar-right");
  if (!left || !right || typeof ResizeObserver === "undefined") return;
  const fit = () => {
    left.dataset.topbarDensity = "full";
    if (left.scrollWidth > left.clientWidth) left.dataset.topbarDensity = "tight";

    const first = right.querySelector("#agent-guide-controls:not(:empty), #top-open-target-split");
    if (!first) return;
    const edge = right.getBoundingClientRect().left;
    for (const density of ["full", "compact", "short"]) {
      right.dataset.topbarDensity = density;
      if (first.getBoundingClientRect().left >= edge - 0.5) break;
    }
  };
  const resize = new ResizeObserver(fit);
  const mutations = new MutationObserver(fit);
  for (const track of [left, right]) {
    resize.observe(track);
    mutations.observe(track, { subtree: true, childList: true, characterData: true });
  }
  document.fonts?.addEventListener("loadingdone", fit);
  fit();
  return () => {
    resize.disconnect();
    mutations.disconnect();
    document.fonts?.removeEventListener("loadingdone", fit);
  };
}
