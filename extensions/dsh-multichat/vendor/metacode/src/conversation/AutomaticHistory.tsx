import { useEffect, useRef, useState, type RefObject } from 'react';
import { LoaderCircle } from 'lucide-react';
import './history.css';

type Props = {
  identity: string; cursor?: string | number; hasMore: boolean; busy: boolean; error?: string;
  containerRef: RefObject<HTMLDivElement | null>; enabled?: boolean;
  edge?: 'start' | 'end';
  onEarlier: () => Promise<unknown>;
};
/** Invisible pagination boundary. Reading position is owned by the conversation, not the request. */
export function AutomaticHistory(props: Props) {
  const sentinel = useRef<HTMLDivElement>(null);
  const latest = useRef(props); latest.current = props;
  const attempted = useRef(''), inFlight = useRef(false), burst = useRef(0);
  const [slow, setSlow] = useState(false);
  const retryRef = useRef<() => void>(() => {});
  useEffect(() => {
    setSlow(false);
    if (!props.busy) return;
    const timer = setTimeout(() => setSlow(true), 500);
    return () => clearTimeout(timer);
  }, [props.identity, props.busy]);
  useEffect(() => {
    const element = props.containerRef.current, marker = sentinel.current;
    if (!element || !marker) return;
    let stopped = false, frame = 0, settleFrame = 0;
    attempted.current = ''; inFlight.current = false; burst.current = 0;
    const check = async () => {
      const value = latest.current;
      if (stopped || document.hidden || value.enabled === false || !value.hasMore || value.busy || value.error || inFlight.current || element.clientHeight === 0 || burst.current >= 8) return;
      const threshold = Math.max(400, element.clientHeight);
      if ((value.edge === 'end' ? element.scrollHeight - element.scrollTop - element.clientHeight : element.scrollTop) > threshold) return;
      const key = JSON.stringify([value.identity, value.cursor]);
      if (attempted.current === key) return;
      attempted.current = key; inFlight.current = true; burst.current++;
      try { await value.onEarlier(); }
      finally { if (!stopped) { inFlight.current = false; schedule(); } }
    };
    const schedule = () => { cancelAnimationFrame(frame); cancelAnimationFrame(settleFrame); frame = requestAnimationFrame(() => { settleFrame = requestAnimationFrame(() => { void check(); }); }); };
    const intent = () => { burst.current = 0; schedule(); };
    retryRef.current = () => { attempted.current = ''; burst.current = 0; void latest.current.onEarlier().finally(schedule); };
    element.addEventListener('scroll', schedule, { passive: true });
    element.addEventListener('wheel', intent, { passive: true });
    element.addEventListener('pointerdown', intent);
    element.addEventListener('keydown', intent);
    const observer = typeof IntersectionObserver === 'undefined' ? undefined : new IntersectionObserver(schedule, { root: element, rootMargin: `${Math.max(400, element.clientHeight)}px 0px` });
    observer?.observe(marker);
    const resize = typeof ResizeObserver === 'undefined' ? undefined : new ResizeObserver(schedule);
    resize?.observe(element);
    // Two frames let initial position restoration finish before checking the top.
    frame = requestAnimationFrame(schedule);
    const update = () => schedule();
    marker.addEventListener('history-check', update);
    return () => {
      stopped = true; cancelAnimationFrame(frame); cancelAnimationFrame(settleFrame); observer?.disconnect(); resize?.disconnect();
      element.removeEventListener('scroll', schedule); element.removeEventListener('wheel', intent);
      element.removeEventListener('pointerdown', intent); element.removeEventListener('keydown', intent);
      marker.removeEventListener('history-check', update);
    };
  }, [props.identity, props.containerRef, props.edge]);
  useEffect(() => { sentinel.current?.dispatchEvent(new Event('history-check')); }, [props.cursor, props.hasMore, props.busy, props.error, props.enabled]);
  return <div ref={sentinel} className="history-boundary">
    {props.error ? <div className="history-feedback" role="status"><span>{props.edge === 'end' ? '后续消息暂时无法读取' : '较早消息暂时无法读取'}</span><button type="button" onClick={() => retryRef.current()}>重试</button></div>
      : slow && <div className="history-feedback" role="status" aria-label="正在读取历史消息"><LoaderCircle size={14} className="history-spinner" /></div>}
  </div>;
}
