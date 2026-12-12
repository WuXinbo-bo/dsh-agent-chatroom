import {useRef,useState} from 'react';
import {X} from 'lucide-react';

export function RemoveMember({name,disabled,onRemove}:{name:string;disabled:boolean;onRemove:()=>Promise<void>}) {
  const dialog=useRef<HTMLDialogElement>(null);
  const [pending,setPending]=useState(false);
  const [error,setError]=useState('');
  const remove=async()=>{
    if(pending)return;
    setPending(true);setError('');
    try{await onRemove();dialog.current?.close();}
    catch(failure){setError(failure instanceof Error?failure.message:String(failure));}
    finally{setPending(false);}
  };
  return <>
    <button type="button" disabled={disabled} aria-label={`移除 ${name}`} title="移出群聊" onClick={()=>{setError('');dialog.current?.showModal()}}><X size={14}/></button>
    <dialog ref={dialog} className="group-remove-dialog" aria-label={`将 ${name} 移出群聊`} onCancel={e=>{if(pending)e.preventDefault()}}>
      <strong>将 {name} 移出群聊？</strong>
      <p>已有消息和历史会话会保留。移出后，该成员不再参与新消息。</p>
      {error&&<p role="alert">{error}</p>}
      <footer><button type="button" autoFocus disabled={pending} onClick={()=>dialog.current?.close()}>取消</button>
        <button type="button" disabled={pending} onClick={()=>void remove()}>{pending?'正在移出…':'移出群聊'}</button></footer>
    </dialog>
  </>;
}
