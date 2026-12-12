import { useEffect, useRef, useState } from 'react';

/** Smooth incoming chunks inside one reply; no delays in the scheduler or ledger. */
export function useReplyReveal(text: string, live: boolean, claimAnimation?: () => boolean) {
  const [animate] = useState(() => claimAnimation?.() || false);
  const [shown, setShown] = useState(() => animate ? [...new Intl.Segmenter().segment(text)][0]?.segment || '' : text);
  const current = useRef(shown), target = useRef(text); target.current = text;
  const streamed = useRef(live);
  const [reduced, setReduced] = useState(() => typeof matchMedia !== 'undefined' && matchMedia('(prefers-reduced-motion: reduce)').matches);
  useEffect(() => {
    const media = matchMedia('(prefers-reduced-motion: reduce)');
    const change = () => setReduced(media.matches);
    media.addEventListener('change', change); return () => media.removeEventListener('change', change);
  }, []);
  useEffect(() => {
    const update = (value: string) => { current.current = value; setShown(value); };
    if (live) streamed.current = true;
    // Revisions replace text exactly. Never type the old answer into a new one.
    // Live text has already been batched by the native stream and refresh
    // pipeline. Render that real increment in this commit instead of adding
    // another typing buffer, including the final preview-to-reply handoff.
    // Whole-result arrivals still get the reveal.
    if (reduced || streamed.current || !animate || !text.startsWith(current.current) || document.hidden) { update(text); return; }
    if (current.current === text) return;
    const segmenter = new Intl.Segmenter(), started = performance.now();
    let frame = 0, last = 0;
    const step = (now: number) => {
      if (now - last >= 40) {
        last = now;
        const rest = [...segmenter.segment(target.current.slice(current.current.length))].map(s => s.segment);
        // Catch large buffered chunks quickly; an entire result never waits
        // seconds behind a decorative typewriter effect.
        update(now - started > 450 ? target.current : current.current + rest.slice(0, Math.max(1, Math.ceil(rest.length / 3))).join(''));
      }
      if (current.current !== target.current) frame = requestAnimationFrame(step);
    };
    frame = requestAnimationFrame(step);
    const visible = () => { if (document.hidden) { cancelAnimationFrame(frame); update(target.current); } };
    document.addEventListener('visibilitychange', visible);
    return () => { cancelAnimationFrame(frame); document.removeEventListener('visibilitychange', visible); };
  }, [text, live, animate, reduced]);
  const direct = reduced || live || streamed.current;
  return { text: direct ? text : shown, revealing: !direct && shown !== text };
}
