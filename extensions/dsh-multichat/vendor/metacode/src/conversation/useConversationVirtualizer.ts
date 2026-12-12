import { useLayoutEffect, useRef, useState } from 'react';
import { useVirtualizer } from '@tanstack/react-virtual';
import type { ConversationScroll } from './useConversationScroll';

export function useConversationVirtualizer(scroll: ConversationScroll, keys: string[], estimateSize: (index: number) => number) {
  const listRef = useRef<HTMLDivElement>(null);
  const [margin, setMargin] = useState(0);
  const measured = useRef(new Map<string, number>());
  const virtual = keys.length > 40;
  useLayoutEffect(() => {
    const container = scroll.containerRef.current, list = listRef.current;
    if (!container || !list) return;
    const measure = () => {
      setMargin(Math.max(0, list.getBoundingClientRect().top - container.getBoundingClientRect().top + container.scrollTop));
      if (!virtual) for (const row of list.querySelectorAll<HTMLElement>('[data-history-id]')) measured.current.set(row.dataset.historyId!, row.getBoundingClientRect().height);
    };
    measure();
    const observer = typeof ResizeObserver === 'undefined' ? undefined : new ResizeObserver(measure);
    observer?.observe(container); if (scroll.contentRef.current) observer?.observe(scroll.contentRef.current);
    return () => observer?.disconnect();
  }, [scroll.containerRef, scroll.contentRef, scroll.elements.container, scroll.elements.content, virtual]);
  useLayoutEffect(() => {
    const available = new Set(keys);
    for (const key of measured.current.keys()) if (!available.has(key)) measured.current.delete(key);
    if (!virtual && listRef.current) for (const row of listRef.current.querySelectorAll<HTMLElement>('[data-history-id]')) measured.current.set(row.dataset.historyId!, row.getBoundingClientRect().height);
  });
  const virtualizer = useVirtualizer<HTMLDivElement, Element>({
    count: keys.length, getScrollElement: () => scroll.containerRef.current,
    getItemKey: index => keys[index], estimateSize: index => measured.current.get(keys[index]) || estimateSize(index), overscan: 8, enabled: virtual,
    anchorTo: 'end', followOnAppend: false, scrollMargin: margin,
    useFlushSync: false, useAnimationFrameWithResizeObserver: true
  });
  // Growing the partially visible message changes content below the reading
  // anchor. Only rows wholly above the viewport may compensate its offset.
  virtualizer.shouldAdjustScrollPositionOnItemSizeChange = (item, _delta, instance) => item.end <= (instance.scrollOffset || 0);
  scroll.virtualizerRef.current = virtual ? virtualizer : null; scroll.keysRef.current = keys;
  return { virtualizer, virtual, listRef, margin, rows: virtual ? virtualizer.getVirtualItems() : keys.map((key, index) => ({ key, index, start: 0 })) };
}
