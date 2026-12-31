import { useLayoutEffect, useMemo, useRef, useState } from "react";
import type { RecordState } from "../../../shared/types";

export function commonPrefixLength(shown: string, target: string[]): number {
  const points = Array.from(shown);
  let length = 0;
  while (length < points.length && points[length] === target[length]) length++;
  return length;
}

export function captionStep(pending: number, elapsedMs: number) {
  const speed = 1 + Math.max(0, pending - 12) / 12;
  const interval = 65 / speed;
  const count = Math.min(pending, Math.floor(elapsedMs / interval));
  return { count, consumedMs: count * interval };
}

export function useCaptionTypewriter(text: string, state: RecordState, exiting: boolean) {
  const [motion] = useState(() => window.matchMedia("(prefers-reduced-motion: reduce)"));
  const [reducedMotion, setReducedMotion] = useState(motion.matches);
  const [shown, setShown] = useState("");
  const lastStep = useRef<number | null>(null);
  const target = useMemo(() => Array.from(text), [text]);
  const active = state !== "idle" && state !== "error" && !exiting;
  const length = active ? commonPrefixLength(shown, target) : 0;
  const shownText = exiting || (active && reducedMotion) ? text : target.slice(0, length).join("");

  useLayoutEffect(() => {
    const update = () => setReducedMotion(motion.matches);
    motion.addEventListener("change", update);
    return () => motion.removeEventListener("change", update);
  }, [motion]);

  useLayoutEffect(() => {
    const current = active ? shownText : "";
    if (current !== shown) setShown(current);
    const pending = target.length - length;
    if (!active || reducedMotion || !pending) {
      lastStep.current = null;
      return;
    }

    let frame: number;
    const advance = (now: number) => {
      lastStep.current ??= now;
      const { count, consumedMs } = captionStep(pending, now - lastStep.current);
      if (!count) {
        frame = requestAnimationFrame(advance);
        return;
      }
      lastStep.current += consumedMs;
      setShown(target.slice(0, length + count).join(""));
    };
    frame = requestAnimationFrame(advance);
    return () => cancelAnimationFrame(frame);
  }, [active, reducedMotion, shown, shownText, target, length]);

  return { shownText, reducedMotion };
}
