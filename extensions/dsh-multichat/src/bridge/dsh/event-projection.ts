import type { Message, Session } from '../../../vendor/metacode/server/workbench/types.js';
import type { ActivitySemanticType } from '../../../vendor/metacode/server/activity/types.js';
import { canonicalActivity } from '../../../vendor/metacode/server/activity/normalize.js';
import { record, type DshEvent } from '../../shared/contracts.js';
import { STEERING_CANCEL_REASON } from './input-delivery.js';
import { GROUP_REQUEST_RETRIES, GROUP_RETRY_LIMIT_REASON } from './retry-budget.js';

const diagnosticOnly = new Set([
  'step/start', 'step/end', 'request/header', 'request/context', 'agent/inbox/spliced',
  'system/message', 'developer/message', 'permission/preset', 'sandbox/mode', 'approval/policy',
  'session/end-seed',
  'session/title', 'plugin:dsh-session-presence/state',
  // Bash's job bookkeeping is not another tool execution. Its actual result
  // is already represented by tool/result; the native Session retains both.
  'job/registered', 'job/settled',
]);
const contentText = (value: unknown, kind = 'text'): string => Array.isArray(value)
  ? value.filter(v => record(v).type === kind).map(v => String(record(v).text ?? '')).join('\n') : '';
const createdAt = (event: DshEvent) => new Date(Number.isFinite(event.time) ? event.time : 0).toISOString();
const parsed = (value: unknown) => { try { return typeof value === 'string' ? record(JSON.parse(value)) : record(value); } catch { return {}; } };

/** Classify the Tool identity, never the assistant's prose or a command's output. */
function toolKind(name: string): {category: ActivitySemanticType; eventType: string; title: string} {
  if (/^(bash|shell|exec_command|terminal|command)(?:$|[._/])/.test(name)) return {category:'command',eventType:'command_execution',title:'运行命令'};
  if (/^(read|read_file|list_directory|glob|grep)(?:$|[._/])/.test(name)) return {category:'read',eventType:'file_read',title:'查看资料'};
  if (/^(write|write_file|edit|edit_file|apply_patch|replace|delete_file)(?:$|[._/])/.test(name)) return {category:'file',eventType:'file_change',title:'修改文件'};
  if (/^(web|search|web_search|web_fetch|fetch_url)(?:$|[._/])/.test(name)) return {category:'search',eventType:'web_search',title:'搜索资料'};
  if (/^(mcp__|mcp[./])/.test(name)) return {category:'mcp',eventType:'mcp_tool_call',title:'调用 MCP 工具'};
  if (/^(todo|update_plan)(?:$|[._/])/.test(name)) return {category:'todo',eventType:'todo_list',title:'更新计划'};
  return {category:'tool',eventType:'tool_call',title:'调用工具'};
}

/** DSH's model surface also contains injected context. Only human/group inputs open conversation turns. */
type ProjectionState={messages:Message[];calls:Map<string,Record<string,unknown>>;turn?:unknown};
const freshState=():ProjectionState=>({messages:[],calls:new Map()});
function appendEvents(events:readonly DshEvent[],nativeId:string,state:ProjectionState):Message[]{
  const {messages,calls}=state;
  let turn=state.turn;
  for (const event of events) {
    const data = record(event.data), identity = `dsh:${nativeId}:${event.seq}`;
    if (event.type === 'turn/start') turn = data.turn;
    const turnId = `${nativeId}:turn:${data.turn ?? turn ?? 'unknown'}`;
    const common = {id:identity,createdAt:createdAt(event),sourceId:identity,turnRunId:turnId};
    const activity = (semanticType:ActivitySemanticType, phase:'started'|'running'|'completed'|'failed', title:string, text:string, detail?:unknown, id=identity) => canonicalActivity({
      id,sourceId:identity,rawType:event.type,provider:'dsh',actor:{kind:'main',id:nativeId},
      scope:{sessionId:nativeId,turnId},semanticType,phase,sequence:event.seq,occurredAt:common.createdAt,title,summary:text,detail,
    });
    if (event.type === 'user/message') {
      const source = record(data.source);
      // AGENTS.md, skills, runtime/time context and frozen branch material are
      // model input, not additional user prompts. Keep them in DSH's durable log.
      if (!['user','dsh-multichat'].includes(String(source.kind))) continue;
      messages.push({...common,id:String(data.id || identity),role:'user',text:contentText(data.content),
        payload:{clientMutationId:source.requestId,nativeSource:source,dshSeq:event.seq}});
    } else if (event.type === 'assistant/message') {
      const message = record(data.message), reasoning = contentText(message.content,'reasoning');
      const phase = data.transient===true?'running':'completed';
      if (reasoning) messages.push({...common,id:identity+':reasoning',role:'event',eventType:'reasoning',normalizedType:'reasoning',activityCategory:'reasoning',activityPhase:phase,text:reasoning,
        activity:activity('reasoning',phase,'分析与推理',reasoning),payload:{dshSeq:event.seq,...(data.transient===true?{transient:true}:{})}});
      const text = contentText(message.content);
      const tools = Array.isArray(message.content) && message.content.some(c=>record(c).type==='tool-call');
      if (text) messages.push({...common,id:String(message.id || identity),role:'assistant',eventType:'assistant',normalizedType:'assistant',text,
        activity:activity('message','completed','成员回复',text),
        payload:{dshSeq:event.seq,interrupted:data.interrupted===true,...(tools?{phase:'commentary'}:{}),...(data.transient===true?{transient:true}:{})}});
    } else if (['tool/call','tool/result','tool/ptc-dispatch-start','tool/ptc-dispatch'].includes(event.type)) {
      const start = event.type==='tool/call'||event.type==='tool/ptc-dispatch-start';
      const nested = event.type.startsWith('tool/ptc-');
      const result = nested ? data : record(data.message);
      const callId = String(nested?data.subCallId:start?data.callId:result.toolCallId);
      if (start) calls.set(callId,data);
      const call = calls.get(callId) || data;
      const name = String(call.name || '工具'), args = parsed(call.arguments);
      const kind = toolKind(name), failed = !start&&result.isError===true;
      const phase = start?'started':failed?'failed':'completed';
      const output = start?'':contentText(result.content), meta = record(data.meta);
      const path = args.file_path ?? args.path;
      const detail = {
        toolName:name,callId,arguments:args,...(nested?{parentCallId:data.parentCallId}:{}),
        ...(args.command??args.cmd?{command:args.command??args.cmd}:{}),
        ...(meta.cwd??args.workdir?{cwd:meta.cwd??args.workdir}:{}),
        ...(path?{path,changes:kind.category==='file'?[{path,kind:/^write/.test(name)?'add':'update'}]:undefined}:{}),
        ...(!start?{output,isError:failed,...(typeof meta.exitCode==='number'?{exitCode:meta.exitCode}:{}),error:data.error}:{}),
      };
      const text = start ? String(args.description || kind.title) : output;
      messages.push({...common,sourceId:callId,role:'event',eventType:kind.eventType,normalizedType:start?'tool.started':'tool.completed',activityCategory:kind.category,activityPhase:phase,text,activityDetail:detail,
        activity:{...activity(kind.category,phase,kind.title,text,detail,`dsh:${nativeId}:call:${callId}`),sourceId:callId},payload:{dshSeq:event.seq,nativeEvent:event.type}});
    } else if (event.type === 'turn/start') {
      messages.push({...common,role:'event',eventType:'turn.started',normalizedType:'turn.started',activityPhase:'started',text:'开始执行',activity:{...activity('status','started','运行轮次','开始执行'),rawType:'turn.started'},payload:{dshSeq:event.seq}});
    } else if (event.type === 'turn/end') {
      const reason = record(data.reason), kind = String(reason.kind);
      const steered=kind==='aborted' && record(reason.reason).kind==='hook' && record(reason.reason).reason===STEERING_CANCEL_REASON;
      const retryLimit=kind==='aborted' && record(reason.reason).kind==='hook' && record(reason.reason).reason===GROUP_RETRY_LIMIT_REASON;
      const failed=kind==='error'||retryLimit;
      const eventType = retryLimit?'turn.failed':kind==='completed'?'turn.completed':steered?'turn.steered':kind==='aborted'?'turn.stopped':kind==='interrupted'||kind==='forked'?'turn.interrupted':kind==='blocked'?'turn.paused':kind==='max-tokens'?'turn.completed':kind==='error'?'turn.failed':'dsh.turn.unknown';
      const text = String(record(reason.error).message || (retryLimit?`连续调用失败，${GROUP_REQUEST_RETRIES} 次自动重试后已停止；请检查连接后手动重试`:steered?'已按新指令中断本轮':({completed:'本轮已完成',aborted:'本轮已停止',interrupted:'本轮已中断',forked:'会话已分支',blocked:'本轮已暂停','max-tokens':'输出达到上限',error:'本轮执行失败'} as Record<string,string>)[kind]) || '回合结果待核对');
      const phase = failed?'failed':'completed';
      messages.push({...common,role:failed?'error':'event',eventType,activityPhase:phase,text,
        activityDetail:kind==='max-tokens'?{stopReason:'max_tokens'}:undefined,
        activity:{...activity(failed?'error':'status',phase,'运行轮次',text),rawType:eventType},payload:{dshSeq:event.seq,nativeReason:reason}});
    } else if (event.type === 'llm/retry') {
      const exceeded=Number(data.retry)>GROUP_REQUEST_RETRIES;
      const text=exceeded?'连续调用失败，正在停止自动重试':`调用失败，准备第 ${data.retry} 次重试`;
      messages.push({...common,role:'event',eventType:event.type,activityCategory:'status',activityPhase:exceeded?'failed':'running',text,
        activity:activity('status',exceeded?'failed':'running','模型连接',text,data),payload:{dshSeq:event.seq,nativeEvent:event.type,data}});
    } else if (event.type === 'approval/asked' || event.type === 'approval/decided') {
      const asked = event.type==='approval/asked', phase=asked?'started':'completed';
      const outcome = String(data.outcome || '');
      const text = asked ? '等待你的审批' : ({'allowed-once':'已批准这一次',rejected:'你已拒绝本次操作',cancelled:'本次审批已取消'} as Record<string,string>)[outcome] || '审批已处理';
      messages.push({...common,role:'event',eventType:asked?'permission.requested':'permission.resolved',activityCategory:'status',activityPhase:phase,text,
        activity:activity('status',phase,'权限审批',text,data),
        payload:{dshSeq:event.seq,nativeEvent:event.type,data}});
    } else if (!diagnosticOnly.has(event.type)) {
      // Forward-compatible diagnostics stay inspectable without inventing a receipt.
      messages.push({...common,role:'event',eventType:event.type,activityCategory:'unknown',text:event.type,
        activity:activity('unknown','completed','未识别活动',event.type,data),payload:{dshSeq:event.seq,nativeEvent:event.type,data}});
    }
  }
  state.turn=turn;
  return messages;
}

export function projectDshEvents(events:readonly DshEvent[],nativeId:string):Message[]{
  return appendEvents(events,nativeId,freshState());
}

/** Native sequences are immutable. Rebuild only after a truncation/rewrite;
 * otherwise retain turn/tool context and project the appended suffix once. */
export class DshEventProjector {
  private state=freshState();
  private count=0;
  private lastSequence:number|undefined;
  private liveSignature='';
  private output:Message[]=this.state.messages;
  revision=0;
  constructor(private readonly nativeId:string){}
  update(events:readonly DshEvent[],live?:DshEvent):Message[]{
    const reset=events.length<this.count || (this.count>0 && events[this.count-1]?.seq!==this.lastSequence);
    if(reset){this.state=freshState();this.count=0;}
    const length=this.state.messages.length;
    // slice only the appended events, never the already projected history.
    if(events.length>this.count)appendEvents(events.slice(this.count),this.nativeId,this.state);
    this.count=events.length;this.lastSequence=events.at(-1)?.seq;
    const signature=live?JSON.stringify(live):'';
    if(reset || length!==this.state.messages.length || signature!==this.liveSignature){
      this.liveSignature=signature;
      this.output=live
        ? [...this.state.messages,...appendEvents([live],this.nativeId,{messages:[],calls:this.state.calls,turn:this.state.turn})]
        : this.state.messages;
      this.revision++;
    }
    return this.output;
  }
}

export function statusFromProjection(messages: readonly Message[], running: boolean): Session['status'] {
  if (running) return 'running';
  const end = messages.findLast(m=>/^turn\.(completed|failed|paused|stopped|interrupted|steered)$/.test(m.eventType||''));
  if (!end) return 'idle';
  return end.eventType==='turn.completed'?'completed':end.eventType==='turn.failed'?'failed':end.eventType==='turn.paused'?'paused':end.eventType==='turn.stopped'?'stopped':'interrupted';
}
