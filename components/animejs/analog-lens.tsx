"use client";

import { useEffect, useRef, type CSSProperties } from "react";
import { createLens, type LensOptions } from "./lens-engine";

type AnalogLensProps = LensOptions & {
  className?: string;
  style?: CSSProperties;
};

/**
 * Hairline drawing of an analog zoom lens that telescopes out once,
 * when it scrolls into view. No controls.
 */
export function AnalogLens({ className, style, ink, paper, stroke, delay, duration, decay, playOnView, onComplete }: AnalogLensProps) {
  const ref = useRef<HTMLDivElement>(null);
  const done = useRef(onComplete);
  done.current = onComplete;

  useEffect(() => {
    if (!ref.current) return;
    const lens = createLens(ref.current, {
      ink, paper, stroke, delay, duration, decay, playOnView,
      onComplete: () => done.current?.(),
    });
    return () => lens.destroy();
  }, [ink, paper, stroke, delay, duration, decay, playOnView]);

  return <div ref={ref} className={className} style={style} />;
}