// Pool frame intervals within a scenario, without counting time between runs.
// Click latency starts when input is dispatched. Report timer backlog separately.
function percentile(samples, fraction) {
  const times = samples.filter(Number.isFinite).sort((a, b) => a - b);
  if (!times.length) return null;
  return Number(times[Math.ceil(times.length * fraction) - 1].toFixed(1));
}

export function summarizeWebgl(groups) {
  return groups.flatMap(({ n, opened, runs }) =>
    Object.entries(Object.groupBy(runs, run => run.mode)).map(([mode, trials]) => {
      const gaps = trials.flatMap(({ frames, start }) =>
        frames.map((time, i) => time - (frames[i - 1] ?? start)));
      const duration = trials.reduce((sum, run) => sum + run.end - run.start, 0);
      const picks = trials.flatMap(run => run.picks);
      const draws = picks.map(p => p.draw).filter(Number.isFinite);
      const correct = trials.filter(run => run.correct);
      const final = correct.flatMap(run => run.picks.slice(-1));
      const ready = p => opened ? p.line : p.active;
      return {
        nodes: n, drawer: opened ? "open" : "closed", mode,
        correct: correct.length, trials: trials.length, frames: gaps.length,
        fps: Number((1000 * gaps.length / duration).toFixed(1)),
        frameP95: percentile(gaps, 0.95),
        clicks: picks.length, submitted: draws.length,
        opens: trials.reduce((sum, run) => sum + (run.opens ?? 0), 0),
        overlap: trials.reduce((sum, run) => sum + (run.overlap ?? 0), 0),
        ready: picks.filter(p => Number.isFinite(ready(p))).length,
        drawP50: percentile(draws, 0.5), drawP95: percentile(draws, 0.95),
        backlogP95: percentile(picks.map(p => p.t - p.targetTime), 0.95),
        finalP50: percentile(final.map(ready), 0.5),
        finalP95: percentile(final.map(ready), 0.95),
        scheduledP95: percentile(final.map(p => p.t - p.targetTime + ready(p)), 0.95),
      };
    })
  );
}
