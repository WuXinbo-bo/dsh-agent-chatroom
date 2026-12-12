import { useEffect, useMemo, useRef, useState } from 'react';
import { HistoryReader } from './historyReader';

export function useHistoryReader(identity: string) {
  const reader = useMemo(() => new HistoryReader(), [identity]);
  const current = useRef(reader); current.current = reader;
  const [state, setState] = useState({ reader, busy: false, error: '' });
  useEffect(() => { reader.activate(); return () => reader.cancel(); }, [reader]);
  return {
    busy: state.reader === reader && state.busy,
    error: state.reader === reader ? state.error : '',
    read: <T,>(key: string, load: (signal: AbortSignal) => Promise<T>, apply: (page: T) => boolean | void) => reader.read(key, load, (page) => {
      if (current.current !== reader) return false;
      return apply(page);
    }, (busy, error) => {
      if (current.current !== reader) return;
      setState({ reader, busy, error });
    })
  };
}
