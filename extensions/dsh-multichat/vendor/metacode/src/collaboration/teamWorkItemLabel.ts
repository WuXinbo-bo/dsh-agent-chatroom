import type {TeamActivity} from '../../server/tasks/teamActivity';
import type {TeamWorkItem} from '../../server/tasks/teamWork';
import {contributionState} from '../../server/tasks/groupContributions';

/** Native completion, required contribution and engineering acceptance are distinct facts. */
export function teamWorkItemLabel(a:TeamActivity,item:TeamWorkItem):string {
  if(item.superseded)return '已替代，保留原结果';
  if(item.executionResult?.status)return {passed:'验收通过',failed:'验收未通过',blocked:'受阻', 'not-run':'未运行'}[item.executionResult.status];
  if((a.work?.conversation?.participation?.schemaVersion || 0)>=5&&item.participation?.contributionKey) {
    const state=contributionState(a,item);
    return {satisfied:'已完成',failed:'尚未完成',running:'进行中',pending:item.after.length?'等待前置贡献':'待接续'}[state];
  }
  return {waiting:'待接续',running:'进行中',done:'已完成',cancelled:'已取消'}[item.state];
}
