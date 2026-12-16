// Copyright 2026 Scott Friedman. Licensed under the Apache License, Version 2.0.
/**
 * Runs slow work (Monte Carlo bands) for the latest inputs only. A call while a run is in
 * flight marks it stale; when the run finishes, one more run starts with whatever the
 * inputs are then, and the stale result is dropped. Inputs that change faster than the
 * work runs never queue up behind it.
 */
export function latest<T>(run: () => Promise<T>, apply: (t: T) => void, fail: (e: unknown) => void = (e) => console.error(e)): () => void {
  let busy = false,
    again = false;
  const kick = (): void => {
    if (busy) {
      again = true;
      return;
    }
    busy = true;
    again = false;
    run()
      .then((t) => {
        if (!again) apply(t);
      })
      .catch(fail)
      .finally(() => {
        busy = false;
        if (again) kick();
      });
  };
  return kick;
}
