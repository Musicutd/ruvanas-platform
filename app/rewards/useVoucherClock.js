"use client";

import { useEffect, useState } from "react";

// Keep weekday changes and exact offer expiries in sync without polling.
export function useVoucherClock(enabled, nextExpiry) {
  const [, tick] = useState(0);
  useEffect(() => {
    if (!enabled) return;
    let timer;
    function schedule() {
      if (document.hidden) return;
      const now = Date.now();
      const untilMinute = 60_000 - (now % 60_000);
      timer = setTimeout(update, Math.min(untilMinute, Math.max(0, nextExpiry - now)));
    }
    function update() {
      clearTimeout(timer);
      if (document.hidden) return;
      tick(value => value + 1);
      // Crossing the expiry changes nextExpiry on the following render.
      if (Date.now() < nextExpiry) schedule();
    }
    schedule();
    document.addEventListener("visibilitychange", update);
    return () => { clearTimeout(timer); document.removeEventListener("visibilitychange", update); };
  }, [enabled, nextExpiry]);
}
