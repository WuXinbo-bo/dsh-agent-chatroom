import {useEffect,useState,type RefObject} from 'react';
import type {CollaborationTimelineEntry} from '../../vendor/metacode/server/tasks/collaborationTypes';

export function replyArrivalKey(entry:CollaborationTimelineEntry) {
  if (entry.message?.role!=='assistant' || entry.historical || entry.visibility!=='group') return undefined;
  if (entry.presentation && !['reply','preview'].includes(entry.presentation.kind)) return undefined;
  return entry.presentation?.replyKey || entry.id;
}

export function useVisibleReplyAuthor(container:HTMLElement|null, content:RefObject<HTMLDivElement|null>, revision:string) {
  const [result,setResult]=useState<{id:string;name:string} | null>(null);
  useEffect(()=>{
    if (!container) return;
    let frame=0;
    function measure(){
      if (!container) return;
      const viewport=container.getBoundingClientRect();
      const row=[...container.querySelectorAll<HTMLElement>('[data-reading-author]')].find(element=>{
        const bounds=element.getBoundingClientRect();
        return bounds.height>viewport.height && bounds.top<viewport.top-38 && bounds.bottom>viewport.top+55;
      });
      const next=row ? {id:row.dataset.historyId!,name:row.dataset.readingAuthor!} : null;
      setResult(previous=>previous?.id===next?.id && previous?.name===next?.name ? previous : next);
    }
    function schedule(){cancelAnimationFrame(frame);frame=requestAnimationFrame(measure);}
    const observer=new ResizeObserver(schedule);
    observer.observe(container);
    if(content.current)observer.observe(content.current);
    container.addEventListener('scroll',schedule,{passive:true});
    schedule();
    return ()=>{observer.disconnect();container.removeEventListener('scroll',schedule);cancelAnimationFrame(frame);};
  },[container,content,revision]);
  return result;
}
