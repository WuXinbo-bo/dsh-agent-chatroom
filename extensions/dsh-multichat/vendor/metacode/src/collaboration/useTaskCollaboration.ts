import { useEffect, useRef, useState } from "react";
import { realtimeCoordinator } from "../realtimeCoordinator";
import { coalescedWorkflowRefresh } from "../workflow/eventRefresh";
import type { CollaborationSnapshot, CollaborationTimeline, CollaborationTimelineEntry } from "../../server/tasks/collaborationTypes";
import { mergeTimeline, reconcileTimeline } from "./timelineModel";
import { useHistoryReader } from "../conversation/useHistoryReader";
import { HistoryPageError } from "../conversation/historyReader";
import { groupRunState } from '../../server/tasks/groupRunState';

export type CollaborationSource = { sessionId?: string; workflowId?: string; taskId?:string };
export type CollaborationRequest = <T>(path: string, init?: RequestInit) => Promise<T>;
type DisplayState={snapshot:CollaborationSnapshot;entries:CollaborationTimelineEntry[];version:string;before?:string;hasMore:boolean;hidden:string[]};
const displayCache=new Map<string,DisplayState>();
function cachedDisplay(key:string){const value=displayCache.get(key);if(value){displayCache.delete(key);displayCache.set(key,value);}return value;}
function saveDisplay(key:string,value:DisplayState){
  // Preserve only the recent window. Earlier pages remain on the server.
  const rows=value.entries.slice(-150),trimmed=rows.length<value.entries.length;
  displayCache.delete(key);displayCache.set(key,{...value,entries:rows,hasMore:trimmed||value.hasMore,before:trimmed&&rows.length?`${rows[0].createdAt}|${rows[0].id}`:value.before});
  while(displayCache.size>12)displayCache.delete(displayCache.keys().next().value!);
}
export function useTaskCollaboration(source: CollaborationSource, request: CollaborationRequest) {
  const {taskId:knownTaskId,...lookupSource}=source;
  const sourceKey=JSON.stringify(lookupSource),query=new URLSearchParams(lookupSource as Record<string,string>).toString();
  const cached=cachedDisplay(sourceKey);
  const [snapshotSource,setSnapshotSource]=useState(sourceKey);
  const [snapshot, setSnapshot] = useState<CollaborationSnapshot | null>(cached?.snapshot || null);
  const [taskId, setTaskId] = useState(knownTaskId || cached?.snapshot.taskContextId || "");
  const [entries, setEntries] = useState<CollaborationTimelineEntry[]>(cached?.entries || []);
  const [error, setError] = useState("");
  const [connectionError, setConnectionError] = useState("");
  const [busy, setBusy] = useState(false);
  const [stopping, setStopping] = useState(false);
  const stopRequest = useRef<{scope:string; id:string} | null>(null);
  const stopLock = useRef(false);
  const [before, setBefore] = useState<string | undefined>(cached?.before);
  const [hasMore, setHasMore] = useState(cached?.hasMore || false);
  const boundary = useRef<string | undefined>(cached?.before);
  function setBoundary(cursor: string | undefined, more: boolean) { boundary.current = cursor; setBefore(cursor); setHasMore(more); }
  const visibleSnapshot=snapshotSource===sourceKey?snapshot:cached?.snapshot || null;
  const visibleRows=snapshotSource===sourceKey?entries:cached?.entries || [];
  const current = useRef({ snapshot:visibleSnapshot, taskId, source }); current.current = { snapshot:visibleSnapshot, taskId, source };
  const generation = useRef(0), locked = useRef(false), version = useRef(cached?.version || ""), paged = useRef(false);
  const epoch = useRef(cached?.snapshot.conversationEpoch || 0);
  const hiddenEntries = useRef(new Set<string>(cached?.hidden));
  function visibleEntries(rows: CollaborationTimelineEntry[]) {
    return rows.filter(row => !hiddenEntries.current.has(row.id));
  }
  const refreshRef = useRef<() => Promise<void>>(async () => {});

  const history = useHistoryReader(`${sourceKey}:${snapshot?.conversationEpoch || 0}`);
  function accept(value: CollaborationSnapshot) {
    const nextEpoch=value.conversationEpoch||0;
    if(nextEpoch<epoch.current)return false;
    if(nextEpoch!==epoch.current){
      epoch.current=nextEpoch;version.current='';paged.current=false;hiddenEntries.current.clear();
      setEntries([]);setBoundary(undefined,false);
    }
    setSnapshot((previous) => {
      if(previous?.conversationEpoch!==value.conversationEpoch)previous=null;
      if (previous && previous.taskContextId === value.taskContextId && previous.revision > value.revision) return previous;
      return { ...value, sessions: value.sessions.map((session) => {
        const existing = previous?.sessions.find((item) => item.id === session.id);
        return existing && existing.revision > session.revision ? existing : session;
      }) };
    });
    return true;
  }
  useEffect(() => {
    const sequence = ++generation.current, controller = new AbortController();
    const saved=cachedDisplay(sourceKey);setSnapshotSource(sourceKey);
    epoch.current=saved?.snapshot.conversationEpoch || 0;version.current=saved?.version || '';paged.current=false;
    setEntries(saved?.entries || []);setSnapshot(saved?.snapshot || null);setBoundary(saved?.before,saved?.hasMore || false);
    hiddenEntries.current=new Set(saved?.hidden);
    let id=knownTaskId || saved?.snapshot.taskContextId || '';
    let retainedSnapshot=saved?.snapshot;
    setTaskId(id);
    const load = async () => {
      if (document.hidden) return;
      if (!id) {
        const context = await request<{ id: string }>(`/api/task-contexts/lookup?${query}`, { signal: controller.signal });
        if (controller.signal.aborted || generation.current !== sequence) return;
        id = context.id; setTaskId(id);
      }
      const retained=retainedSnapshot?.taskContextId===id
        ? `&stateRevision=${retainedSnapshot.revision}&stateEpoch=${retainedSnapshot.conversationEpoch||0}` : '';
      const {snapshot:update,timeline:feed,retainedState}=await request<{snapshot:CollaborationSnapshot;timeline:CollaborationTimeline;retainedState?:boolean}>(`/api/task-contexts/${encodeURIComponent(id)}/collaboration/bootstrap?${query}&since=${encodeURIComponent(version.current)}${retained}`,{signal:controller.signal});
      if (controller.signal.aborted || generation.current !== sequence) return;
      const data=retainedState
        ? {...update,conversation:retainedSnapshot?.conversation,activities:retainedSnapshot?.activities} : update;
      if(!accept(data))return;
      retainedSnapshot=data;
      if((feed.conversationEpoch||0)!==epoch.current)return;
      if (!feed.unchanged) {
        for (const id of feed.hiddenEntryIds || []) hiddenEntries.current.add(id);
        setEntries((previous) => reconcileTimeline(visibleEntries(mergeTimeline(previous, feed.entries)), data));
        if (!paged.current) { setBoundary(boundary.current && feed.before ? (boundary.current < feed.before ? boundary.current : feed.before) : feed.before, feed.hasMore); }
      }
      version.current = feed.version; setConnectionError("");
    };
    let loading: Promise<void> | undefined, trailing = false;
    const safeLoad = (): Promise<void> => {
      if (loading) { trailing = true; return loading; }
      loading = (async () => {
        do {
          trailing = false;
          try { await load(); }
          catch (failure) { if (!controller.signal.aborted && generation.current === sequence) setConnectionError(failure instanceof Error ? failure.message : String(failure)); }
        } while (trailing && !controller.signal.aborted);
      })().finally(() => { loading = undefined; });
      return loading;
    };
    const refresh = coalescedWorkflowRefresh(safeLoad, 450); refreshRef.current = safeLoad;
    const subscriptions = [
      realtimeCoordinator.subscribe("task.collaboration.changed", (detail) => { if (!id || detail.taskContextId === id) refresh.schedule(); }),
      realtimeCoordinator.subscribe("session.changed", (detail) => {
        if (current.current.snapshot?.sessions.some((item) => item.id === detail.sessionId)) {
          if (detail.streaming === true) refresh.scheduleSoon(); else refresh.schedule();
        }
      }),
      realtimeCoordinator.subscribe("session.deleted", detail=>{if(current.current.snapshot?.sessions.some(item=>item.id===detail.sessionId))refresh.schedule();}),
      realtimeCoordinator.subscribeReconcile(refresh.schedule)
    ];
    const visible = () => { if (!document.hidden) refresh.schedule(); };
    document.addEventListener("visibilitychange", visible);
    void safeLoad();
    return () => { generation.current++; controller.abort(); refresh.dispose(); document.removeEventListener("visibilitychange", visible); subscriptions.forEach((unsubscribe) => unsubscribe()); };
  }, [sourceKey,knownTaskId,request]);
  useEffect(()=>{
    if(snapshotSource===sourceKey && snapshot && taskId && snapshot.taskContextId===taskId)saveDisplay(sourceKey,{snapshot,entries,version:version.current,before,hasMore,hidden:[...hiddenEntries.current]});
  },[sourceKey,snapshotSource,snapshot,entries,before,hasMore,taskId]);
  async function mutate(suffix: string, body: Record<string, unknown>, method = "POST") {
    const state = current.current;
    if (!state.snapshot || !state.taskId || locked.current) return;
    locked.current = true; setBusy(true); setError(""); const sequence = generation.current;
    try {
      const data = await request<CollaborationSnapshot>(`/api/task-contexts/${encodeURIComponent(state.taskId)}/collaboration${suffix}`, { method, body: JSON.stringify({ ...state.source, revision: state.snapshot.revision, conversationEpoch:state.snapshot.conversationEpoch || 0, ...body }) });
      if (generation.current !== sequence) return;
      if(!accept(data))return; void refreshRef.current(); return data;
    } catch (failure) { if (generation.current === sequence) { setError(failure instanceof Error ? failure.message : String(failure)); void refreshRef.current(); } }
    finally { locked.current = false; if (generation.current === sequence) setBusy(false); }
  }
  async function stop() {
    const state=current.current;
    if(!state.snapshot||!state.taskId||stopLock.current)return;
    const {activityIds,instructionIds}=groupRunState(state.snapshot);
    if(!activityIds.length&&!instructionIds.length)return;
    const scope=JSON.stringify([state.taskId,state.snapshot.conversationEpoch||0,activityIds,instructionIds]);
    if(stopRequest.current?.scope!==scope)stopRequest.current={scope,id:`collab-stop:${crypto.randomUUID()}`};
    stopLock.current=true;setStopping(true);setError('');const sequence=generation.current;
    try {
      const data=await request<CollaborationSnapshot>(`/api/task-contexts/${encodeURIComponent(state.taskId)}/collaboration/stop`,{
        method:'POST',body:JSON.stringify({...state.source,conversationEpoch:state.snapshot.conversationEpoch||0,
          requestId:stopRequest.current.id,activityIds,instructionIds}),
      });
      if(generation.current!==sequence)return;
      accept(data);void refreshRef.current();return data;
    }catch(failure){if(generation.current===sequence){setError(failure instanceof Error?failure.message:String(failure));void refreshRef.current();}}
    finally{stopLock.current=false;if(generation.current===sequence)setStopping(false);}
  }
  async function loadEarlier() {
    const cursor = boundary.current;
    if (!cursor || !taskId) return;
    const sequence = generation.current, expectedEpoch = epoch.current;
    // The earliest loaded boundary, not latest refreshes, owns pagination from now on.
    paged.current = true;
    await history.read(cursor, async signal => {
      const feed = await request<CollaborationTimeline>(`/api/task-contexts/${encodeURIComponent(taskId)}/collaboration/timeline?${query}&before=${encodeURIComponent(cursor)}`, { signal });
      if (feed.hasMore && (!feed.entries.length || !feed.before || feed.before >= cursor)) throw new HistoryPageError('历史分页未能继续，请稍后重试');
      return feed;
    }, feed => {
      if (generation.current !== sequence || epoch.current !== expectedEpoch || (feed.conversationEpoch || 0) !== expectedEpoch || boundary.current !== cursor) return false;
      for (const id of feed.hiddenEntryIds || []) hiddenEntries.current.add(id);
      setEntries(previous => visibleEntries(mergeTimeline(previous, feed.entries, true)));
      setBoundary(feed.before, feed.hasMore);
    });
  }

  return { snapshot:visibleSnapshot, taskId, entries:visibleRows, error: error || connectionError, connectionError: !error && Boolean(connectionError), setError, busy, mutate, stop, stopping, hasMore, before, historyBusy: history.busy, historyError: history.error, loadEarlier, refresh: () => { setError(""); return refreshRef.current(); } };
}
