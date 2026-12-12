import { useEffect, useRef, useState, type PointerEvent } from 'react';
import { ArrowDown, ArrowLeft, ChevronLeft, ChevronRight, List, Search, X } from 'lucide-react';
import type { QuestionAnchor, QuestionIndex } from '../../server/conversationNavigationTypes';
import type { ConversationScroll, ReadingBookmark } from './useConversationScroll';
import type { ConversationReading, NavigationTransport } from './useConversationReading';
import { navigationError } from './navigationError';
import { ReadingPreferencesControls, useReadingPreferences } from './readingPreferences';

type Props<T extends { id: string }> = { identity: string; epoch: number; revision: string; enabled?: boolean; transport?: NavigationTransport<T>; reading: ConversationReading<T>; scroll: ConversationScroll };
export function ConversationNavigator<T extends { id: string }>({ identity, epoch, revision, enabled = true, transport, reading, scroll }: Props<T>) {
  useReadingPreferences();
  const [expanded, setExpanded] = useState(false), [pinned, setPinned] = useState(false);
  const [query, setQuery] = useState(''), [offset, setOffset] = useState<number | undefined>();
  const [index, setIndex] = useState<QuestionIndex | null>(null), [error, setError] = useState(''), [loading, setLoading] = useState(false);
  const [preview, setPreview] = useState<QuestionAnchor | null>(null), [active, setActive] = useState('');
  const [returnPoint, setReturnPoint] = useState<ReadingBookmark | null>(null), [moving, setMoving] = useState(false);
  const [retry, setRetry] = useState(0);
  const destination = useRef<QuestionAnchor | null>(null);
  const host = useRef<HTMLElement>(null), rail = useRef<HTMLDivElement>(null), search = useRef<HTMLInputElement>(null);
  const current = useRef({ identity, epoch, transport, reading, scroll }); current.current = { identity, epoch, transport, reading, scroll };
  const sequence = useRef(0), navigation = useRef(0), dragging = useRef(false);
  useEffect(() => {
    navigation.current++; dragging.current = false; destination.current = null; setLoading(false); setIndex(null); setExpanded(false); setPinned(false); setQuery(''); setOffset(undefined); setPreview(null); setReturnPoint(null); setActive(''); setError(''); setMoving(false);
  }, [identity, epoch]);
  // Metadata only; token/tool streaming does not change this user-message revision.
  useEffect(() => {
    if (!enabled || !transport) return;
    const abort = new AbortController(), request = ++sequence.current;
    const timer = setTimeout(async () => {
      setLoading(true); setError('');
      try {
        const value = await current.current.transport!.questions({ epoch: String(epoch), ...(query ? { q: query } : {}), ...(offset !== undefined ? { offset: String(offset) } : {}) }, abort.signal);
        if (abort.signal.aborted || request !== sequence.current || current.current.identity !== identity) return;
        if (value.conversationEpoch !== epoch) throw new Error('对话已变化，请重新打开导航');
        setIndex(value);
      } catch (failure) { if (!abort.signal.aborted && request === sequence.current) setError(navigationError(failure)); }
      finally { if (!abort.signal.aborted && request === sequence.current) setLoading(false); }
    }, query ? 220 : 80);
    return () => { abort.abort(); clearTimeout(timer); };
  }, [identity, epoch, revision, query, offset, enabled, Boolean(transport), retry]);
  useEffect(() => {
    const element = scroll.containerRef.current; if (!element || !index) return;
    let frame = 0;
    const update = () => {
      cancelAnimationFrame(frame); frame = requestAnimationFrame(() => {
        const top = element.getBoundingClientRect().top;
        const row = [...element.querySelectorAll<HTMLElement>('[data-navigation-position]')].find(row => row.getBoundingClientRect().bottom > top + 2);
        if (!row) return;
        const position = row.dataset.navigationPosition!;
        setActive(index.marks.filter(question => question.position <= position).at(-1)?.id || index.marks[0]?.id || '');
      });
    };
    update(); element.addEventListener('scroll', update, { passive: true });
    return () => { cancelAnimationFrame(frame); element.removeEventListener('scroll', update); };
  }, [index, identity, scroll.elements.container, reading.items]);
  useEffect(() => {
    const close = (event: globalThis.PointerEvent) => { if (!host.current?.contains(event.target as Node)) { setPinned(false); setExpanded(false); } };
    if (expanded) document.addEventListener('pointerdown', close);
    return () => document.removeEventListener('pointerdown', close);
  }, [expanded]);
  async function go(question: QuestionAnchor) {
    const value = current.current, token = ++navigation.current;
    if (!returnPoint) setReturnPoint(value.scroll.bookmark());
    destination.current = question; setMoving(true); setError(''); setPreview(question);
    value.scroll.setFollowing(false);
    const opened = await value.reading.open(question.id);
    if (token !== navigation.current || current.current.identity !== identity) return;
    const located = opened && await value.scroll.locate(question.id);
    if (token !== navigation.current || current.current.identity !== value.identity || current.current.epoch !== value.epoch) return;
    if (opened && !located) setError('定位已被滚动打断，可重新选择');
    setMoving(false); setExpanded(false); setPinned(false);
  }
  async function back() {
    if (!returnPoint) return;
    const value = current.current, token = ++navigation.current;
    setMoving(true);
    if (await value.reading.open(returnPoint.id) && token === navigation.current && current.current.identity === identity) {
      const located = await value.scroll.locate(returnPoint.anchor.id, returnPoint.anchor.offset, returnPoint.anchor.workKey);
      if (located && token === navigation.current && current.current.identity === value.identity) setReturnPoint(null);
    }
    if (token === navigation.current) setMoving(false);
  }
  async function latest() {
    const token = ++navigation.current, origin = current.current; reading.latest(); setReturnPoint(null); setMoving(false); setError('');
    await new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
    if (token === navigation.current && current.current.identity === origin.identity && current.current.epoch === origin.epoch) current.current.scroll.jump();
  }
  function at(y: number) {
    const bounds = rail.current?.getBoundingClientRect(), marks = index?.marks;
    if (!bounds || !marks?.length) return null;
    return marks[Math.round(Math.max(0, Math.min(1, (y - bounds.top) / bounds.height)) * (marks.length - 1))];
  }
  const move = (event: PointerEvent<HTMLDivElement>) => { const question = at(event.clientY); if (question) setPreview(question); };
  if (!enabled || !transport) return null;
  const marks = index?.marks || [], highlighted = preview || marks.find(question => question.id === active) || marks.at(-1);
  return <>
    <nav ref={host} className={`conversation-navigator ${expanded ? 'is-expanded' : ''}`} aria-label="对话问题导航"
      onMouseEnter={() => setExpanded(true)} onMouseLeave={() => { if (!pinned && !dragging.current && !host.current?.contains(document.activeElement)) setExpanded(false); }}
      onFocus={() => setExpanded(true)} onBlur={event => { if (!pinned && !event.currentTarget.contains(event.relatedTarget as Node)) setExpanded(false); }}
      onKeyDown={event => { if (event.key === 'Escape') { event.preventDefault(); dragging.current = false; setExpanded(false); setPinned(false); host.current?.querySelector<HTMLButtonElement>('.question-navigation-trigger')?.focus(); setExpanded(false); } }}>
      <button type="button" className="question-navigation-trigger" aria-label="浏览对话问题" title="按你的消息定位" aria-expanded={expanded} onClick={() => { setExpanded(true); setPinned(true); requestAnimationFrame(() => search.current?.focus()); }}><List size={15}/></button>
      <div className="question-rail" ref={rail} role="slider" tabIndex={0} aria-label="按用户消息定位" aria-valuemin={1} aria-valuemax={Math.max(1, index?.total || 0)} aria-valuenow={(highlighted?.ordinal || 0) + 1} aria-valuetext={highlighted ? `第 ${highlighted.ordinal + 1} 条：${highlighted.text}` : '暂无用户消息'} aria-orientation="vertical"
        onPointerMove={move} onPointerLeave={() => { if (!dragging.current) setPreview(null); }}
        onPointerDown={event => { if (event.button !== 0) return; dragging.current = true; event.currentTarget.setPointerCapture(event.pointerId); move(event); }}
        onPointerUp={event => { if (!dragging.current) return; dragging.current = false; event.currentTarget.releasePointerCapture(event.pointerId); const question = at(event.clientY); if (question) void go(question); }}
        onPointerCancel={() => { dragging.current = false; }} onLostPointerCapture={() => { dragging.current = false; }}
        onKeyDown={event => {
          const cursor = Math.max(0, marks.findIndex(question => question.id === highlighted?.id));
          const next = event.key === 'Home' ? 0 : event.key === 'End' ? marks.length - 1 : ['ArrowDown', 'ArrowRight'].includes(event.key) ? Math.min(marks.length - 1, cursor + 1) : ['ArrowUp', 'ArrowLeft'].includes(event.key) ? Math.max(0, cursor - 1) : -1;
          if (next >= 0) { event.preventDefault(); setPreview(marks[next]); }
          if (['Enter', ' '].includes(event.key) && highlighted) { event.preventDefault(); void go(highlighted); }
        }}>
        {marks.map((question, index) => <span key={question.id} className={`${question.id === active ? 'is-current' : ''} ${question.id === highlighted?.id ? 'is-preview' : ''}`} style={{ top: `${marks.length === 1 ? 50 : index * 100 / (marks.length - 1)}%` }} />)}
      </div>
      {expanded && <section className="question-directory" aria-label="用户消息目录">
        <header><strong>你的消息</strong><small>{index?.total || 0} 条</small><button type="button" aria-label="关闭问题导航" onClick={() => { setExpanded(false); setPinned(false); }}><X size={14}/></button></header>
        <label className="question-search"><Search size={14}/><input ref={search} aria-label="搜索本对话的问题" placeholder="查找你说过的话" value={query} onChange={event => { setQuery(event.target.value); setOffset(0); }}/></label>
        {highlighted && <div className="question-preview"><small>第 {highlighted.ordinal + 1} 条 · {highlighted.private ? '仅收件人' : highlighted.createdAt ? new Date(highlighted.createdAt).toLocaleDateString() : '历史消息'}</small><p>{highlighted.text}</p><button type="button" disabled={moving} onClick={() => void go(highlighted)}>定位这条消息</button></div>}
        <div className="question-directory-list" aria-busy={loading}>{index?.questions.map(question => <button type="button" key={question.id} aria-current={question.id === active ? 'location' : undefined} onMouseEnter={() => setPreview(question)} onFocus={() => setPreview(question)} onClick={() => void go(question)}><small>{question.ordinal + 1}</small><span>{question.text}</span></button>)}{index && !index.questions.length && <p>{query ? '没有找到匹配的问题' : '还没有用户消息'}</p>}</div>
        <footer><button type="button" aria-label="较早的问题" disabled={!index || index.offset === 0 || loading} onClick={() => setOffset(Math.max(0, index!.offset - index!.limit))}><ChevronLeft size={14}/></button><small>{index?.matched ? `${index.offset + 1}–${Math.min(index.offset + index.limit, index.matched)} / ${index.matched}` : '0'}</small><button type="button" aria-label="较新的问题" disabled={!index?.hasMore || loading} onClick={() => setOffset(index!.offset + index!.limit)}><ChevronRight size={14}/></button></footer>
        <ReadingPreferencesControls/>
      </section>}
    </nav>
    {(returnPoint || reading.focused || moving || error || reading.error) && <div className="conversation-reading-actions" role="status">
      {returnPoint && <button type="button" disabled={moving} onClick={() => void back()}><ArrowLeft size={13}/>返回刚才位置</button>}
      {reading.focused && <button type="button" onClick={() => void latest()}><ArrowDown size={13}/>回到最新消息</button>}
      {moving && <span>正在定位…</span>}
      {(error || reading.error) && <span>{error || reading.error}<button type="button" onClick={() => { if (reading.error && destination.current) void go(destination.current); else { setRetry(value => value + 1); setError(''); } }}>{reading.error ? '重试定位' : '刷新导航'}</button></span>}
    </div>}
  </>;
}
