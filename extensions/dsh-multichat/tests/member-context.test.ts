import assert from 'node:assert/strict';
import test from 'node:test';
import type { PromptAssembly } from '@deepseek-ai/dsh-system-prompt';
import { Context } from '@deepseek-ai/cordis';
import { SystemPrompt, renderPrompt, renderContextSnapshot } from '@deepseek-ai/dsh-system-prompt';
import { createScope } from '@deepseek-ai/dsh-scope';
import type { TaskCollaboration } from '../vendor/metacode/server/tasks/collaborationTypes.js';
import { memberRuntimeContext, groupRuntimeContext, groupPromptAssembly } from '../src/bridge/dsh/member-context.js';
import { collaborationDeliveryId } from '../vendor/metacode/server/tasks/collaborationIdentity.js';
import { projectDshEvents } from '../src/bridge/dsh/event-projection.js';
import { collaborationTimelineEntries, renderPublicCollaborationContext } from '../vendor/metacode/server/tasks/collaborationTimeline.js';
import { groupHistoryPrefix, branchMaterial } from '../vendor/metacode/server/tasks/groupBranch.js';
import type { Session } from '../vendor/metacode/server/workbench/types.js';
import type { TeamActivity } from '../vendor/metacode/server/tasks/teamActivity.js';

const marker='PRIVATE-MARKER-8bd52';
function fixture():TaskCollaboration {
  return {schemaVersion:1,taskContextId:'task',executionRoot:'/work',revision:1,reviewed:{},decisions:[],
    participants:[{sessionId:'a',label:'甲 {{literal}}',writeScope:[],permission:'reply'},{sessionId:'b',label:'乙',writeScope:[],permission:'reply'}],
    instructions:[{id:'dm',text:marker,mode:'queue',visibility:'private',responsePolicy:'each',references:[],fingerprint:'dm',createdAt:new Date(1).toISOString(),
      deliveries:[{sessionId:'a',status:'delivered',turnId:'renewed-dm',admissionAttempts:['older-dm'],receipt:'replied',replyMessageId:'private-reply'}]},
    {id:'public',text:'请公开回复',mode:'queue',visibility:'group',responsePolicy:'each',references:[],fingerprint:'public',createdAt:new Date(10).toISOString(),
      deliveries:[{sessionId:'a',status:'delivered'},{sessionId:'b',status:'delivered'}]}]};
}

test('member identity uses current room labels and exact admitted visibility without copying private material',()=>{
  const state=fixture();
  const privateText=memberRuntimeContext(state,'a','隔离验收',['renewed-dm']);
  assert.match(privateText,/甲 \{\{literal\}\}/);assert.match(privateText,/本轮已接收输入范围：仅收件人私信/);
  assert.doesNotMatch(privateText,new RegExp(marker));assert.doesNotMatch(memberRuntimeContext(state,'b','隔离验收',[]),new RegExp(marker));
  const publicText=memberRuntimeContext(state,'a','隔离验收',[collaborationDeliveryId('task','public','a')]);
  assert.match(publicText,/本轮已接收输入范围：群内公开/);
  state.participants[0].label='改名后的甲';
  assert.match(memberRuntimeContext(state,'a','隔离验收',['older-dm']),/改名后的甲/);
  assert.match(memberRuntimeContext(state,'a','隔离验收',['older-dm']),/本轮已接收输入范围：仅收件人私信/);
});

test('group scope removes the competing scheduler surface without mutating the host assembly',()=>{
  const assembly={sections:[{name:'team:policy',text:'native scheduler'},{name:'host:identity',text:'host'},{name:'tool:bash',text:'bash'}],
    contexts:[{name:'team:identity',text:'You are the Team Lead named "lead". Use list_agents({}) to find your teammates.'},{name:'host:workspace',text:'/work'},{name:'multichat:member',text:'甲'},{name:'multichat:capabilities',text:'read'}],variables:{model:'x'},
    tools:['bash','read','send_message','spawn_teammate','team_task_update','subagent_fork','adapter.delegate'].map(name=>({name,description:name,parameters:{}}))} as PromptAssembly;
  const before=structuredClone(assembly),adapted=groupPromptAssembly(assembly);
  assert.deepEqual(assembly,before);assert.deepEqual(adapted.tools.map(t=>t.name),['bash','read']);
  assert.deepEqual(adapted.sections.map(s=>s.name),['host:identity','tool:bash','multichat:policy']);
  assert.deepEqual(adapted.contexts,assembly.contexts,'required native facts retain provenance; group system policy owns public identity');
  assert.match(renderPrompt(adapted),/公开作者、当前成员身份和本回合职责以 multichat:member/);
  assert.doesNotMatch(renderPrompt(adapted),/native scheduler/);
});

test('group identity policy survives DSH required-context refresh at actual request admission',async()=>{
  const ctx=new Context(),plugin=ctx.plugin(SystemPrompt);
  let adapter:ReturnType<Context['plugin']>|undefined;
  try {
    await new Promise<void>((resolve,reject)=>{
      adapter=ctx.plugin({inject:['systemPrompt'],async apply(injected){
        const key={},scope=createScope(injected,key);
        try {
          scope.ctx.systemPrompt.section({name:'team:policy',order:600,text:'native scheduler'});
          for(const name of ['harness:source','app:web-surface','ui:deliverable-file-references'])
            scope.ctx.systemPrompt.section({name,order:610,text:`PROJECT_PRESENTATION_${name}`});
          for(const name of ['harness:source','app:web-surface'])
            scope.ctx.systemPrompt.context({name,order:130,text:`HOST_PROJECT_${name}`});
          scope.ctx.systemPrompt.section({name:'user:custom',order:620,text:'USER_POLICY_RETAINED'});
          scope.ctx.systemPrompt.context({name:'team:identity',order:125,required:true,text:'You are the Team Lead named "lead". Use list_agents({}).'});
          scope.ctx.systemPrompt.context({name:'multichat:member',order:126,required:true,text:'群聊发言身份是甲；当前贡献仅属于本人。'});
          const original=await injected.systemPrompt.assemble({scope:key});
          // Required registrations really are reinserted; checking assembly
          // alone gave a false impression that the native identity was gone.
          const filtered={...original,contexts:original.contexts.filter(c=>c.name!=='team:identity')};
          assert.match(renderContextSnapshot(injected.systemPrompt.refreshContext(filtered,{scope:key})),/Team Lead/);
          const admitted=injected.systemPrompt.refreshContext(groupPromptAssembly(original),{scope:key});
          assert.match(renderPrompt(admitted),/只表示底层会话归属/);
          assert.match(renderPrompt(admitted),/不赋予现实亲历或共同生活记忆/);
          assert.match(renderPrompt(admitted),/用户设定的虚构或角色扮演按其设定进行/);
          assert.match(renderPrompt(admitted),/公开交流先接住当下的话/);
          assert.match(renderPrompt(admitted),/不能把常见原因当成已查明的事实/);
          assert.doesNotMatch(renderPrompt(admitted),/native scheduler/);
          assert.match(renderContextSnapshot(admitted),/群聊发言身份是甲/);
          assert.equal(admitted.contexts.filter(c=>c.name==='team:identity').length,1);
          const chat=injected.systemPrompt.refreshContext(groupPromptAssembly(original,{permission:'reply',replyTools:'web',workspaceAccess:'none'}),{scope:key});
          assert.doesNotMatch(renderPrompt(chat),/PROJECT_PRESENTATION_/,'no DSH development or file-card instructions on conversational turns');
          assert.doesNotMatch(renderContextSnapshot(chat),/HOST_PROJECT_/,'optional host checkout and URL must not redefine the user conversation subject');
          assert.match(renderPrompt(chat),/USER_POLICY_RETAINED/);
          assert.match(renderContextSnapshot(chat),/群聊发言身份是甲/);
          assert.equal(chat.contexts.filter(c=>c.name==='team:identity').length,1);
          for(const workspaceAccess of ['read','write'] as const) {
            const engineering=injected.systemPrompt.refreshContext(groupPromptAssembly(original,{permission:'approve',replyTools:'web',workspaceAccess}),{scope:key});
            for(const name of ['harness:source','app:web-surface','ui:deliverable-file-references'])
              assert.ok(renderPrompt(engineering).includes(`PROJECT_PRESENTATION_${name}`));
            assert.match(renderContextSnapshot(engineering),/HOST_PROJECT_harness:source/);
            assert.match(renderContextSnapshot(engineering),/HOST_PROJECT_app:web-surface/);
          }
          resolve();
        } catch(error){reject(error);}
        finally {await scope.dispose();}
      }});
    });
  } finally {await adapter?.dispose();await plugin.dispose();}
});

test('private group reception uses host-wide responsibility context instead of the borrowed member voice',()=>{
  const state=fixture();
  const participation={chatRouting:true};
  state.conversation={schemaVersion:1,exchanges:[{id:'exchange',turns:[{sessionId:'a',mutationId:'private-route',instructionId:'public',workItemId:'route'}],work:{items:[{id:'route',participation}]}} as unknown as TeamActivity]};
  const text=memberRuntimeContext(state,'a','内部接收',['private-route']);
  assert.match(text,/不代表该成员发言/);assert.match(text,/不能只登记当前连接成员的责任/);
  assert.match(text,/最终回答的文本内容/);assert.match(text,/不能只放在推理通道/);
  assert.doesNotMatch(text,/你在当前群聊中的发言身份是/);
  assert.match(memberRuntimeContext(state,'a','正式回复',['other-input']),/你在当前群聊中的发言身份是/);
});

test('native role and contribution scope follow the exact admitted input, not earlier reception or queued work',()=>{
  const state=fixture();
  state.conversation={schemaVersion:1,exchanges:[{id:'exchange',turns:[
    {sessionId:'a',mutationId:'route',instructionId:'public',workItemId:'route'},
    {sessionId:'a',mutationId:'current',instructionId:'public',workItemId:'new-question'},
    {sessionId:'a',mutationId:'future',instructionId:'public',workItemId:'old-reason'},
  ],work:{items:[
    {id:'route',purpose:'PRIVATE_RECEPTION',participation:{chatRouting:true}},
    {id:'new-question',purpose:'ANSWER_NEW_QUESTION'},
    {id:'old-reason',purpose:'CONTINUE_OLD_REASON'},
  ]}} as unknown as TeamActivity]};
  const text=memberRuntimeContext(state,'a','任务范围',['current']);
  assert.match(text,/ANSWER_NEW_QUESTION/);
  assert.doesNotMatch(text,/PRIVATE_RECEPTION|CONTINUE_OLD_REASON|不代表该成员发言/);
  assert.match(memberRuntimeContext(state,'a','任务范围',['route']),/不代表该成员发言/);
});

test('optional reading remains optional in native system context, distinct from required work',()=>{
  const state=fixture();
  state.conversation={schemaVersion:1,exchanges:[{id:'exchange',turns:[
    {sessionId:'a',mutationId:'notice',instructionId:'public',workItemId:'notice'},
    {sessionId:'a',mutationId:'duty',instructionId:'public',workItemId:'duty'},
  ],work:{items:[
    {id:'notice',purpose:'READ_PEER_MESSAGE',participation:{optional:true,triggerIds:['peer-public-result']}},
    {id:'duty',purpose:'REQUIRED_CONTRIBUTION'},
  ]}} as unknown as TeamActivity]};
  const notice=memberRuntimeContext(state,'a','接话边界',['notice']);
  assert.match(notice,/可选接话判断，不是新派发的本人任务/);
  assert.match(notice,/用户没有再次提问/);assert.match(notice,/participation:pass/);
  assert.doesNotMatch(notice,/这是本回合要完成的范围|只完成当前明确派发的工作|REQUIRED_CONTRIBUTION/);
  const duty=memberRuntimeContext(state,'a','接话边界',['duty']);
  assert.match(duty,/REQUIRED_CONTRIBUTION/);assert.match(duty,/这是本回合要完成的范围/);
  assert.doesNotMatch(duty,/可选接话判断/);
});

test('exact engineering handoff and its feedback retain their phase without claiming execution tools',()=>{
  const state=fixture();
  state.conversation={schemaVersion:1,exchanges:[{id:'exchange',turns:[
    {sessionId:'a',mutationId:'handoff',instructionId:'public',workItemId:'check'},
    {sessionId:'a',mutationId:'feedback',instructionId:'public',workItemId:'explain'},
    {sessionId:'a',mutationId:'execution',instructionId:'public',workItemId:'read'},
    {sessionId:'a',mutationId:'chat',instructionId:'public',workItemId:'chat'},
    {sessionId:'a',mutationId:'routing',instructionId:'public',workItemId:'route'},
  ],work:{conversation:{participation:{schemaVersion:5}},items:[
    {id:'check',sessionId:'a',purpose:'核对实际成果',access:'reply',participation:{requirements:['execution']}},
    {id:'explain',sessionId:'a',purpose:'回应未完成的检查',access:'reply',participation:{feedbackFor:'check'}},
    {id:'read',sessionId:'a',purpose:'实际读取成果',access:'execute',executionContract:{acceptance:['实际读取'],artifacts:[],verifies:[]}},
    {id:'chat',sessionId:'a',purpose:'普通聊天',access:'reply'},
    {id:'route',sessionId:'a',access:'reply',participation:{chatRouting:true}},
  ]}} as unknown as TeamActivity]};
  for(const input of ['handoff','feedback']) {
    const text=memberRuntimeContext(state,'a','工程群',[input]);
    assert.match(text,/当前阶段：工程交接，尚未实际执行/);
    assert.match(text,/按已保存的能力事实，用 requests/);
    assert.match(text,/保存能力确实不足时如实说明/);
  }
  for(const input of ['execution','chat','routing','unknown'])
    assert.doesNotMatch(memberRuntimeContext(state,'a','工程群',[input]),/当前阶段：工程交接/);
  const execution=memberRuntimeContext(state,'a','工程群',['execution']);
  assert.match(execution,/当前阶段：实际工程执行/);assert.match(execution,/只说公开正文仍未交付/);
  state.conversation.exchanges[0].work!.items[2].executionContract=undefined;
  assert.doesNotMatch(memberRuntimeContext(state,'a','工程群',['execution']),/提交本项 result/,'legacy work without a saved result contract does not acquire one');
  state.conversation.exchanges[0].work!.items[0].sessionId='b';
  assert.doesNotMatch(memberRuntimeContext(state,'a','工程群',['feedback']),/当前阶段：工程交接/,'another member cannot supply execution scope through feedback');
});

test('native group context reuses Meta-Code confirmed decisions and withdrawals on every refresh',()=>{
  const state=fixture(),sessions=[{id:'a',title:'甲',messages:[]},{id:'b',title:'乙',messages:[]}];
  state.decisions=[{id:'confirmed',kind:'decision',text:'验收代号 AGREEMENT-7c14',references:[],createdAt:new Date(5).toISOString()}];
  const context=()=>groupRuntimeContext(state,sessions,'b','测试群',[collaborationDeliveryId('task','public','b')]);
  assert.match(context(),/用户确认决定 \[confirmed/);assert.match(context(),/AGREEMENT-7c14/);assert.doesNotMatch(context(),new RegExp(marker));
  state.decisions[0].withdrawnAt=new Date(15).toISOString();
  assert.match(context(),/以下确认已被用户撤回/);assert.doesNotMatch(context(),/用户确认决定 \[confirmed/);
  state.participants[1].label='改名后的乙';assert.match(context(),/你的称呼：改名后的乙/);
});

test('resumed public work sees separately accepted duties without admitting queued or private questions',()=>{
  const state=fixture();
  state.instructions.push({...state.instructions[1],id:'later',text:'LATER_RAW_MESSAGE'});
  const exchange=(id:string,task:string,routing='applied')=>({id,turns:[],work:{conversation:{participation:{routing:{state:routing}}},items:[
    {id:`${id}-item`,sessionId:'a',purpose:task,state:'waiting',participation:{contributionKey:id}},
    {id:`${id}-peer`,sessionId:'b',purpose:'OTHER_MEMBER_TASK',state:'waiting',participation:{contributionKey:'peer'}},
  ]}} as unknown as TeamActivity);
  const current=exchange('public','CURRENT_RECIPE');
  current.turns=[{sessionId:'a',mutationId:'current',instructionId:'public',workItemId:'public-item'}] as TeamActivity['turns'];
  state.conversation={schemaVersion:1,exchanges:[current,exchange('later','SEPARATE_PET_QUESTION'),exchange('dm',marker),exchange('queued','UNACCEPTED_TASK','pending')]};
  const text=memberRuntimeContext(state,'a','任务边界',['current']);
  assert.match(text,/CURRENT_RECIPE/);assert.match(text,/另行派发给你的贡献.*SEPARATE_PET_QUESTION/);
  assert.doesNotMatch(text,/LATER_RAW_MESSAGE|OTHER_MEMBER_TASK|UNACCEPTED_TASK|PRIVATE-MARKER/);
  state.conversation.exchanges[1].work!.items[0].state='done';
  assert.doesNotMatch(memberRuntimeContext(state,'a','任务边界',['current']),/SEPARATE_PET_QUESTION/);
});

test('DSH private replies stay private in the shared timeline, public context, and public branch prefix',()=>{
  const state=fixture(),messages=projectDshEvents([
    {seq:0,time:2,type:'turn/start',data:{turn:1}},
    {seq:1,time:3,type:'user/message',data:{id:'private-input',source:{kind:'dsh-multichat',requestId:'renewed-dm'},content:[{type:'text',text:marker}]}},
    {seq:2,time:4,type:'user/message',data:{id:'context',source:{kind:'runtime-context'},content:[{type:'text',text:'internal identity'}]}},
    {seq:3,time:5,type:'assistant/message',data:{turn:1,message:{id:'private-reply',content:[{type:'text',text:marker}]}}},
    {seq:4,time:6,type:'turn/end',data:{turn:1,reason:{kind:'completed'}}},
    {seq:5,time:11,type:'turn/start',data:{turn:2}},
    {seq:6,time:12,type:'user/message',data:{id:'public-input',source:{kind:'dsh-multichat',requestId:collaborationDeliveryId('task','public','a')},content:[{type:'text',text:'请公开回复'}]}},
    {seq:7,time:13,type:'assistant/message',data:{turn:2,message:{id:'public-reply',content:[{type:'text',text:'公开答复'}]}}},
    {seq:8,time:14,type:'turn/end',data:{turn:2,reason:{kind:'completed'}}},
  ],'native-a');
  const sessions=['a','b'].map(id=>({id,title:id==='a'?'甲':'乙',messages:id==='a'?messages:[],ownerUserId:'local-owner',scopeKind:'workspace',workspaceId:'workspace',codexThreadId:null,engine:'dsh',engineSessionId:null,
    createdAt:new Date(0).toISOString(),updatedAt:new Date(14).toISOString(),status:'completed',revision:1,pendingInputs:[],usage:{input_tokens:0,cached_input_tokens:0,output_tokens:0,reasoning_output_tokens:0}} satisfies Session));
  const entries=collaborationTimelineEntries(state,sessions);
  assert.equal(entries.find(e=>e.message?.id==='private-reply')?.visibility,'private');
  assert.equal(entries.find(e=>e.message?.id==='public-reply')?.visibility,'group');
  const shared=renderPublicCollaborationContext(state,sessions,'b');
  assert.match(shared,/公开答复/);assert.doesNotMatch(shared,new RegExp(marker+'|internal identity'));
  const prefix=groupHistoryPrefix(state,sessions,'message:a:public-reply');
  assert.doesNotMatch(JSON.stringify(prefix),new RegExp(marker));
  const branched={...state,instructions:[],history:prefix};
  assert.doesNotMatch(branchMaterial(branched,'a'),new RegExp(marker));
  assert.doesNotMatch(branchMaterial(branched,'b'),new RegExp(marker));
});
