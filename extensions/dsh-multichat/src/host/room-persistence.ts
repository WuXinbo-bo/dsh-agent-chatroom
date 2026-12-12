import type { TaskContextStore } from '../../vendor/metacode/server/tasks/context.js';
import type { TaskCollaborationStore } from '../../vendor/metacode/server/tasks/collaboration.js';
import type { TaskCollaboration } from '../../vendor/metacode/server/tasks/collaborationTypes.js';
import { OWNER, type MemberRecord, type RoomRecord } from '../shared/contracts.js';
import type { Repository } from './repository.js';

export type RoomPlan = {
  kind:'room-plan'; state:'prepared'|'complete'; digest:string;
  room:RoomRecord; members:MemberRecord[]; workspaceId:string;
  ledger:Pick<TaskCollaboration,'participants'> & Partial<TaskCollaboration>;
};

/** Recoverable publication across the source stores' own transaction boundaries. */
export class RoomPersistence {
  constructor(private readonly repo:Repository,private readonly contexts:TaskContextStore,private readonly collaboration:TaskCollaborationStore,private readonly checkpoint: (step:string)=>void=()=>{}) {}
  commit(key:string,plan:RoomPlan):RoomRecord {
    const previous=this.repo.operation<RoomPlan>(key);
    if(previous){
      if(previous.kind!=='room-plan'||previous.digest!==plan.digest)throw new Error('重复请求的内容不一致');
      plan=previous;
      const published=this.repo.rooms.get(plan.room.id);
      if(published){
        if(published.memberIds.some(id=>!this.repo.members.has(id)))throw new Error('已发布群聊的成员记录缺失，需要修复存储');
        if(plan.state!=='complete'){plan.state='complete';this.repo.saveOperation(key,plan);}
        return published;
      }
      if(plan.state==='complete')throw new Error('已完成群聊的存储记录缺失');
    }else{this.repo.saveOperation(key,plan);this.checkpoint('prepared');}
    const room=plan.room;
    const context=this.contexts.ensure({kind:'session',id:room.anchorId,executionRoot:room.root},OWNER,plan.workspaceId,room.title);
    room.taskId=context.id;this.checkpoint('context');
    for(const member of plan.members){
      member.view.taskContextId=context.id;
      this.contexts.link(context.id,{kind:'session',id:member.id,executionRoot:room.root},OWNER,plan.workspaceId);
      this.repo.saveMember(member);this.checkpoint(`member:${member.id}`);
    }
    this.collaboration.update(context.id,room.root,undefined,value=>Object.assign(value,structuredClone(plan.ledger),{taskContextId:context.id,executionRoot:room.root}));
    this.checkpoint('ledger');
    // A room becomes visible only after every member, link and history exists.
    this.repo.saveRoom(room);this.checkpoint('published');
    plan.state='complete';this.repo.saveOperation(key,plan);
    return room;
  }
  recover() {
    for(const {id,value} of this.repo.operations<RoomPlan>())if(value.kind==='room-plan'&&value.state==='prepared')this.commit(id,value);
  }
}
