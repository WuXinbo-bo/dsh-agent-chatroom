import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { Virtualizer } from '@tanstack/react-virtual';
type Anchor = { id: string; workKey?: string; offset: number };
type Position = { top: number; following: boolean; anchor: Anchor | null };
export type ReadingBookmark = { id: string; anchor: Anchor };
const positions = new Map<string, Position>();

/** Shared reading/follow state. Virtual rows own prepend/measurement compensation themselves. */
export function useConversationScroll(identity: string, version: string, ready = true, latestVersion = version) {
  const containerRef = useRef<HTMLDivElement>(null), contentRef = useRef<HTMLDivElement>(null);
  const [elements, setElements] = useState<{ container: HTMLDivElement | null; content: HTMLDivElement | null }>({ container: null, content: null });
  useLayoutEffect(() => {
    const container = containerRef.current, content = contentRef.current;
    setElements(previous => previous.container === container && previous.content === content ? previous : { container, content });
  });
  const virtualizerRef = useRef<Virtualizer<HTMLDivElement, Element> | null>(null);
  const keysRef = useRef<string[]>([]);
  const following = useRef(true), restoring = useRef(true), previous = useRef(identity);
  const anchor = useRef<Anchor | null>(null), pending = useRef<Position | undefined>(undefined);
  const readyRef = useRef(ready); readyRef.current = ready;
  const correcting = useRef(false);
  const seeking = useRef(0);
  const intent = useRef(0), lastLatest = useRef(latestVersion), wasVirtual = useRef(false);
  const [locating, setLocating] = useState(false);
  const [followingOutput, setFollowingOutput] = useState(true), [unread, setUnread] = useState(false);
  const markFollowing = (value: boolean) => { following.current = value; setFollowingOutput(value); };
  const bottom = () => { const element = containerRef.current; if (element) element.scrollTop = element.scrollHeight; };
  function rememberAnchor() {
    const element = containerRef.current;
    if (!element || following.current) return;
    const viewport = element.getBoundingClientRect();
    const row = [...element.querySelectorAll<HTMLElement>('[data-history-id]')].find(row => {
      const bounds = row.getBoundingClientRect(); return bounds.bottom > viewport.top && bounds.top < viewport.bottom;
    });
    anchor.current = row ? { id: row.dataset.historyId!, workKey: row.dataset.historyWorkKey, offset: row.getBoundingClientRect().top - viewport.top } : anchor.current;
  }
  function restoreAnchor() {
    const element = containerRef.current, saved = anchor.current;
    if (!element || !saved) return false;
    const rows = [...element.querySelectorAll<HTMLElement>('[data-history-id]')];
    const row = rows.find(row => row.dataset.historyId === saved.id) || (saved.workKey ? rows.find(row => row.dataset.historyWorkKey === saved.workKey) : undefined);
    if (row) { element.scrollTop += row.getBoundingClientRect().top - element.getBoundingClientRect().top - saved.offset; return true; }
    // A prepend can unmount the old visible row before it is measured. Locate it by stable key.
    const virtualizer = virtualizerRef.current, index = keysRef.current.indexOf(saved.id);
    if (virtualizer && index >= 0) {
      const offset = virtualizer.getOffsetForIndex(index, 'start');
      if (offset) { element.scrollTop = Math.max(0, offset[0] - saved.offset); return true; }
    }
    return false;
  }
  function save() {
    const element = containerRef.current;
    if (element && !restoring.current) positions.set(previous.current, { top: element.scrollTop, following: following.current, anchor: anchor.current });
  }
  function restore() {
    const element = containerRef.current;
    if (!element || element.clientHeight === 0 || !restoring.current || !readyRef.current) return;
    if (pending.current && !pending.current.following) { element.scrollTop = pending.current.top; restoreAnchor(); }
    else bottom();
    restoring.current = false; rememberAnchor(); save();
  }
  useLayoutEffect(() => {
    seeking.current++; setLocating(false); previous.current = identity; restoring.current = true; intent.current = 0;
    pending.current = positions.get(identity); anchor.current = pending.current?.anchor || null;
    markFollowing(pending.current?.following ?? true); setUnread(false); lastLatest.current = latestVersion;
    const frame = requestAnimationFrame(restore);
    return () => { cancelAnimationFrame(frame); if (positions.size > 100) positions.delete(positions.keys().next().value!); };
  }, [identity, elements.container]);
  useLayoutEffect(() => {
    const changed = lastLatest.current !== latestVersion; lastLatest.current = latestVersion;
    const virtual = Boolean(virtualizerRef.current), switched = virtual !== wasVirtual.current; wasVirtual.current = virtual;
    // Restore static rows before paint. On the static -> virtual boundary the old
    // row may be unmounted; keep its key pinned until the virtualizer has mounted.
    if (!restoring.current && !following.current && (!virtual || switched)) {
      correcting.current = true; restoreAnchor();
    }
    const frame = requestAnimationFrame(() => {
      if (restoring.current) { restore(); return; }
      if (following.current) bottom();
      else {
        if (correcting.current) restoreAnchor();
        correcting.current = false; rememberAnchor(); save(); if (changed) setUnread(true);
      }
    });
    return () => cancelAnimationFrame(frame);
  }, [identity, version, ready, latestVersion]);

  useEffect(() => {
    const element = containerRef.current; if (!element) return;
    const stop = () => { markFollowing(false); rememberAnchor(); save(); };
    const wheel = (event: WheelEvent) => { seeking.current++; setLocating(false); intent.current = performance.now(); if (event.deltaY < 0) stop(); };
    const pointer = (event: PointerEvent) => { seeking.current++; setLocating(false); intent.current = performance.now(); if ((event.target as Element).closest?.('summary, [data-group-disclosure]')) stop(); };
    const key = (event: KeyboardEvent) => {
      seeking.current++; setLocating(false);
      if (['ArrowUp', 'ArrowDown', 'PageUp', 'PageDown', 'Home', 'End', ' '].includes(event.key)) intent.current = performance.now();
      if (['ArrowUp', 'PageUp', 'Home'].includes(event.key) || ['Enter', ' '].includes(event.key) && (event.target as Element).closest?.('summary, [data-group-disclosure]')) stop();
    };
    element.addEventListener('wheel', wheel, { passive: true }); element.addEventListener('pointerdown', pointer); element.addEventListener('keydown', key);
    return () => { element.removeEventListener('wheel', wheel); element.removeEventListener('pointerdown', pointer); element.removeEventListener('keydown', key); };
  }, [identity, elements.container]);
  useLayoutEffect(() => {
    const element = contentRef.current; if (!element || typeof ResizeObserver === 'undefined') return;
    let frame = 0;
    const observer = new ResizeObserver(() => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        if (restoring.current) { restore(); return; }
        if (correcting.current) return;
        if (following.current) bottom();
        else { if (!virtualizerRef.current) restoreAnchor(); rememberAnchor(); save(); }
      });
    }); observer.observe(element);
    return () => { observer.disconnect(); cancelAnimationFrame(frame); };
  }, [identity, elements.content]);
  const jump = () => { seeking.current++; setLocating(false); intent.current = 0; restoring.current = false; markFollowing(true); anchor.current = null; setUnread(false); bottom(); save(); };
  function bookmark(): ReadingBookmark | null {
    const element = containerRef.current; if (!element) return null;
    const top = element.getBoundingClientRect().top;
    const row = [...element.querySelectorAll<HTMLElement>('[data-history-id]')].find(row => row.getBoundingClientRect().bottom > top + 2);
    return row ? { id: row.dataset.navigationId || row.dataset.historyId!, anchor: { id: row.dataset.historyId!, workKey: row.dataset.historyWorkKey, offset: row.getBoundingClientRect().top - top } } : null;
  }
  async function locate(id: string, offset = 12, workKey?: string) {
    const token = ++seeking.current; setLocating(true);
    intent.current = 0; restoring.current = false; correcting.current = false; markFollowing(false);
    anchor.current = { id, offset, workKey };
    let stable = 0, lastTop = NaN;
    for (let attempt = 0; attempt < 60; attempt++) {
      await new Promise<void>(resolve => requestAnimationFrame(() => resolve()));
      if (token !== seeking.current) return false;
      const element = containerRef.current; if (!element) { setLocating(false); return false; }
      const index = keysRef.current.indexOf(id);
      const rows = [...element.querySelectorAll<HTMLElement>('[data-history-id]')];
      const row = rows.find(row => row.dataset.historyId === id || row.dataset.navigationId === id) || (workKey ? rows.find(row => row.dataset.historyWorkKey === workKey) : undefined);
      if (!row) {
        const target = index >= 0 ? virtualizerRef.current?.getOffsetForIndex(index, 'start') : undefined;
        if (target) element.scrollTop = Math.max(0, target[0] - offset);
        continue;
      }
      const delta = row.getBoundingClientRect().top - element.getBoundingClientRect().top - offset;
      element.scrollTop += delta;
      if (Math.abs(element.scrollTop - lastTop) < 1) stable++; else stable = 0;
      lastTop = element.scrollTop;
      if (attempt >= 10 && stable >= 3 && (Math.abs(delta) < 1 || element.scrollTop === 0 || element.scrollTop + element.clientHeight >= element.scrollHeight - 1)) {
        setLocating(false); rememberAnchor(); save(); row.setAttribute('data-navigation-highlight', 'true');
        setTimeout(() => row.removeAttribute('data-navigation-highlight'), 1600); return true;
      }
    }
    setLocating(false); rememberAnchor(); save(); return false;
  }
  useEffect(() => () => { seeking.current++; }, [identity]);
  return { containerRef, contentRef, elements, virtualizerRef, keysRef, following: followingOutput, unread, locating, jump,
    bookmark, locate,
    setFollowing: (value: boolean) => { if (value) jump(); else { markFollowing(false); rememberAnchor(); save(); } },
    onScroll: () => {
      const element = containerRef.current; if (!element || restoring.current || correcting.current) return;
      if (intent.current && performance.now() - intent.current < 1500) markFollowing(element.scrollHeight - element.scrollTop - element.clientHeight < 80);
      rememberAnchor(); save(); if (following.current) setUnread(false);
    }
  };
}
export type ConversationScroll = ReturnType<typeof useConversationScroll>;
