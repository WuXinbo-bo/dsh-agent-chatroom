import {createHash} from 'node:crypto';
import type {RecoveryFailure,RecoveryCode} from '../../shared/recovery.js';
import {record} from '../../shared/contracts.js';

export const RECOVERY_ATTEMPTS=3;
export const RECOVERY_WINDOW_MS=120_000;

/** Consume typed native/provider facts. Message prose is only for display. */
export function classifyRecoveryFailure(error:unknown,now=Date.now()):RecoveryFailure {
  const outer=record(error),value=record(outer.failure),cause=record(outer.cause);
  const facts=Object.keys(value).length?value:Object.keys(cause).length?{...outer,...cause}:outer;
  const code=String(facts.code || outer.name || ''),status=Number(facts.status || facts.statusCode);
  let kind:RecoveryCode='unknown',retryable=false;
  if(code==='SessionAlreadyOwnedError') {kind='session-owned';retryable=true;}
  else if(['AbortError','ABORTED','CANCELLED'].includes(code))kind='cancelled';
  else if(status===429||code==='RATE_LIMIT'){kind='rate-limit';retryable=true;}
  else if(status>=500&&status<=599||['SERVER','SERVICE_UNAVAILABLE','OVERLOADED'].includes(code)){kind='service';retryable=true;}
  else if(['ECONNRESET','ECONNREFUSED','ETIMEDOUT','EAI_AGAIN','ENETUNREACH','UND_ERR_CONNECT_TIMEOUT','UND_ERR_SOCKET','TRANSPORT','NETWORK','TIMEOUT','TimeoutError'].includes(code)){kind='connection';retryable=true;}
  else if(status===401||status===400||status===404||status===422||['AUTH','INVALID_CREDENTIAL','QUOTA','ACCOUNT_QUOTA','INVALID_REQUEST','CONTEXT_WINDOW_EXCEEDED','UNSUPPORTED_REASONING_EFFORT','NO_ADAPTER','MODEL_NOT_FOUND','INVALID_MODEL','INVALID_ARGUMENT','BAD_REQUEST','UNSUPPORTED_MODEL','INPUT_CONFLICT'].includes(code))kind='configuration';
  else if(status===403||['PERMISSION_DENIED','EACCES','EPERM'].includes(code))kind='permission';
  else if(['ENOSPC','EIO','SessionOwnershipLostError','SessionHandleClosedError','SessionReadOnlyError','CORRUPT_SESSION'].includes(code))kind='storage';
  const delay=Number(facts.providerRetryAfterMs || facts.retryAfterMs);
  return {code:kind,retryable,at:new Date(now).toISOString(),...(Number.isFinite(delay)&&delay>0?{retryAfterMs:delay}:{})};
}

export function recoveryDelay(attempt:number,failure?:RecoveryFailure,random=Math.random) {
  const backoff=Math.min(15_000,500*2**Math.max(0,attempt-1));
  return Math.max(failure?.retryAfterMs || 0,Math.round(backoff*(0.5+random())));
}

/** Routes are host-owned endpoint identities. Model scope prevents a broken
 * model from freezing healthy models; no credentials are copied into the ledger. */
export const recoveryDomain=(provider:string,model:string)=>createHash('sha256').update(JSON.stringify([provider,model])).digest('hex');

export function recoveryMessage(code:RecoveryCode) {
  return ({'session-owned':'成员会话暂被占用，正在等待合法写入释放',connection:'连接暂时中断，保留原工作后恢复',
    'rate-limit':'服务限流，等待允许时间后恢复',service:'模型服务暂时不可用，保留原工作后恢复',
    configuration:'模型或连接配置需要调整，原工作已保留',permission:'权限不足，调整成员设置后可继续',
    storage:'会话存储需要处理，请查看记录；原工作已保留',unknown:'原请求需要核对，已有结果和操作已保留',
    'native-failed':'原生调用已结束，原工作尚未完成',execution:'执行记录已保留，可核对并继续未完成工作',cancelled:'本次工作已停止，等待你明确继续'} as const)[code];
}
