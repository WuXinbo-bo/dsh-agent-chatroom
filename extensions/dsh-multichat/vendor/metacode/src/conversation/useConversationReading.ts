import { useEffect, useRef, useState } from 'react';
import type { QuestionIndex, ReadingPage } from '../../server/conversationNavigationTypes';
import { useHistoryReader } from './useHistoryReader';
import { HistoryPageError } from './historyReader';
import { navigationError } from './navigationError';

export type NavigationTransport<T> = {
  questions: (query: Record<string, string>, signal: AbortSignal) => Promise<QuestionIndex>;
  page: (query: Record<string, string>, signal: AbortSignal) => Promise<ReadingPage<T>>;
};
/** A focused historical window is separate from the live tail. Never join across an unloaded gap. */
export function useConversationReading<T extends { id: string }>(identity: string, epoch: number, live: T[], transport?: NavigationTransport<T>) {
  const [focus, setFocus] = useState<{ identity: string; page: ReadingPage<T>; sequence: number } | null>(null);
  const [state, setState] = useState({ identity, busy: false, error: '' });
  const generation = useRef(0), controller = useRef<AbortController | null>(null);
  const current = useRef({ identity, epoch, live, transport, focus }); current.current = { identity, epoch, live, transport, focus };
  const page = focus?.identity === identity && focus.page.conversationEpoch === epoch ? focus.page : null;
  const earlier = useHistoryReader(`${identity}:${focus?.sequence}:before`), later = useHistoryReader(`${identity}:${focus?.sequence}:after`);
  useEffect(() => {
    generation.current++; controller.current?.abort(); setFocus(null); setState({ identity, busy: false, error: '' });
    return () => { generation.current++; controller.current?.abort(); };
  }, [identity, epoch]);
  async function open(id: string) {
    const value = current.current;
    if (!value.transport) return false;
    controller.current?.abort(); const abort = new AbortController(); controller.current = abort;
    const available = value.focus?.identity === identity ? value.focus.page.items : value.live;
    if (available.some(item => item.id === id)) { setState({ identity, busy: false, error: '' }); return true; }
    const sequence = ++generation.current;
    setState({ identity, busy: true, error: '' });
    try {
      const result = await value.transport.page({ around: id, epoch: String(value.epoch) }, abort.signal);
      if (abort.signal.aborted || current.current.identity !== value.identity || current.current.epoch !== value.epoch || generation.current !== sequence) return false;
      if (result.conversationEpoch !== value.epoch || !result.items.some(item => item.id === id)) throw new HistoryPageError('对话已变化，请重新选择消息');
      setFocus({ identity, page: result, sequence }); return true;
    } catch (error) {
      if (!abort.signal.aborted && sequence === generation.current) setState({ identity, busy: false, error: navigationError(error) });
      return false;
    } finally { if (!abort.signal.aborted && sequence === generation.current) setState(previous => ({ ...previous, busy: false })); }
  }
  async function extend(direction: 'before' | 'after') {
    const value = current.current, focused = value.focus;
    if (!focused || focused.identity !== identity || !value.transport) return;
    const cursor = focused.page[direction], more = direction === 'before' ? focused.page.hasBefore : focused.page.hasAfter;
    if (!more || !cursor) return;
    const gate = direction === 'before' ? earlier : later, sequence = focused.sequence;
    await gate.read(cursor, async signal => {
      const result = await value.transport!.page({ [direction]: cursor, epoch: String(value.epoch) }, signal);
      const edge = result[direction], hasMore = direction === 'before' ? result.hasBefore : result.hasAfter;
      if (result.conversationEpoch !== value.epoch || hasMore && (!result.items.length || !edge || (direction === 'before' ? edge >= cursor : edge <= cursor))) throw new HistoryPageError('历史分页未能继续，请稍后重试');
      return result;
    }, result => {
      if (current.current.identity !== identity || generation.current !== sequence) return false;
      setFocus(previous => {
        if (!previous || previous.sequence !== sequence || previous.page[direction] !== cursor) return previous;
        const map = new Map(previous.page.items.map(item => [item.id, item]));
        for (const item of result.items) map.set(item.id, item);
        const positions = { ...previous.page.positions, ...result.positions };
        const items = [...map.values()].sort((a, b) => positions[a.id] < positions[b.id] ? -1 : positions[a.id] > positions[b.id] ? 1 : 0);
        return { ...previous, page: { ...previous.page, items, positions, ...(direction === 'before' ? { before: result.before, hasBefore: result.hasBefore } : { after: result.after, hasAfter: result.hasAfter }) } };
      });
    });
  }
  function latest() { generation.current++; controller.current?.abort(); setFocus(null); setState({ identity, busy: false, error: '' }); }
  return { items: page?.items || live, page, focused: Boolean(page), open, latest,
    busy: state.identity === identity && state.busy, error: state.identity === identity ? state.error : '',
    earlier: { busy: earlier.busy, error: earlier.error, load: () => extend('before') },
    later: { busy: later.busy, error: later.error, load: () => extend('after') } };
}
export type ConversationReading<T extends { id: string }> = ReturnType<typeof useConversationReading<T>>;
