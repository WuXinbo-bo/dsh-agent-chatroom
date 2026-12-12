import {useEffect, useState} from 'react';
import type { RoomRecord } from '../shared/contracts.js';
import { request } from './transport.js';
import {DisplayCache} from './shared-read.js';
export type Ownership = {kind?: 'room'|'member'|'history'; room?: RoomRecord|null};
const updates = new EventTarget();
const rooms=new DisplayCache<Ownership>(80);
export const cachedOwnership=(sessionId:string)=>rooms.get(sessionId);
export function rememberRoom(room: RoomRecord) {
  if (!room.hostSessionId) return;
  const previous=rooms.get(room.hostSessionId);
  if (previous?.kind==='member' || previous?.kind==='history') return;
  rooms.set(room.hostSessionId,{room,kind:'room'});
  updates.dispatchEvent(new CustomEvent('change',{detail:room.hostSessionId}));
}
export async function ownershipForSession(sessionId:string,signal?:AbortSignal){
  const previous=rooms.get(sessionId);
  const value=await request<Ownership>(`/api/multichat/native/ownership?sessionId=${encodeURIComponent(sessionId)}`,{signal});
  const current=rooms.get(sessionId);
  if(current!==undefined&&current!==previous)return current;
  rooms.set(sessionId,value);return value;
}

/** Native Session id → the room attached to it, or null before one exists. */
export async function roomForSession(sessionId: string, signal?: AbortSignal): Promise<RoomRecord | null> {
  const value=await ownershipForSession(sessionId,signal);
  return value.kind==='room'&&!value.room?.archivedAt?(value.room??null):null;
}

type OwnershipState = {sessionId: string; value?: Ownership; loading: boolean; error?: string};
export function useSessionOwnership(sessionId: string) {
  const [attempt, setAttempt] = useState(0);
  const [state, setState] = useState<OwnershipState>({sessionId, value:cachedOwnership(sessionId), loading:true});
  useEffect(() => {
    const controller = new AbortController();
    setState({sessionId, value:cachedOwnership(sessionId), loading:true});
    const update = (event: Event) => {
      if ((event as CustomEvent<string>).detail === sessionId) {
        setState({sessionId, value:cachedOwnership(sessionId), loading:false});
      }
    };
    updates.addEventListener('change',update);
    void ownershipForSession(sessionId,controller.signal).then(value => {
      if (!controller.signal.aborted) setState({sessionId,value,loading:false});
    }).catch(failure => {
      if (!controller.signal.aborted) setState({sessionId,value:cachedOwnership(sessionId),loading:false,error:failure instanceof Error?failure.message:String(failure)});
    });
    return () => {controller.abort(); updates.removeEventListener('change',update);};
  }, [sessionId, attempt]);
  return {
    ...(state.sessionId === sessionId ? state : {sessionId,value:cachedOwnership(sessionId),loading:true}),
    retry: () => setAttempt(value => value+1),
  };
}

/** Member labels a fresh room starts with; the member rail adds the rest. */
export const DEFAULT_MEMBERS = ['成员 A', '成员 B'] as const;
