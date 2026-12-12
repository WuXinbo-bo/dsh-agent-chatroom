import type {RecoveryCode, RecoveryView} from '../shared/recovery.js';

const failureLabel: Record<RecoveryCode,string> = {
  'session-owned':'成员会话暂时被占用', connection:'暂时无法连接成员',
  'rate-limit':'模型请求暂时受限', service:'模型服务暂时不可用', configuration:'成员配置需要检查',
  permission:'权限需要确认', storage:'暂时无法保存工作状态', unknown:'需要核对原请求的结果',
  'native-failed':'成员执行未完成', execution:'原工作尚未完成', cancelled:'本次执行已停止',
};

/** The host owns recovery eligibility and budget. */
export function RecoveryActions({view,busy,onRecover,onSettings,onContinue,onRecord}:{
  view?:RecoveryView;busy:boolean;onRecover:()=>void;
  onSettings:(opener:HTMLButtonElement)=>void;onContinue:()=>void;onRecord:()=>void;
}){
  const actions=view?.actions || ['continue-work','record'];
  const waiting=view?.nextAttemptAt;
  const headline = view?.status==='checking' ? '正在核对原请求的执行结果' : view ? failureLabel[view.code] : '原工作尚未完成，请核对记录后继续。';
  return <div className="group-recovery" data-recovery-state={view?.status || 'paused'}>
    <span className="group-recovery-message" role="status">{headline}
      {waiting && <> · 下次核对 <time dateTime={waiting}>{new Date(waiting).toLocaleTimeString([],{hour:'2-digit',minute:'2-digit',second:'2-digit'})}</time></>}
    </span>
    <div className="group-recovery-actions">
      {actions.includes('recover')&&<button type="button" disabled={busy} onClick={onRecover}>{view?.code==='unknown'?'核对并恢复':view?.status==='paused'?'重新恢复':'恢复原工作'}</button>}
      {actions.includes('settings')&&<button type="button" disabled={busy} onClick={e=>onSettings(e.currentTarget)}>成员设置</button>}
      {actions.includes('continue-work')&&<button type="button" disabled={busy} onClick={onContinue}>继续未完成工作</button>}
      {actions.includes('record')&&<button type="button" onClick={onRecord}>查看记录</button>}
    </div>
    {view?.message && view.message!==headline && <details className="group-recovery-detail"><summary>诊断详情</summary><p>{view.message}</p></details>}
  </div>;
}
