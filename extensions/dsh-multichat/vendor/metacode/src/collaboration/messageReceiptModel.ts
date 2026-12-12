import type { MessageReceipt, MessageReceiptState } from '../../server/tasks/groupMessageReceipts.js';
export { createMessageReceiptIndex } from '../../server/tasks/groupMessageReceipts.js';
export type { MessageReceipt, MessageReceiptState } from '../../server/tasks/groupMessageReceipts.js';

export const messageReceiptLabel: Record<MessageReceiptState, string> = {
  queued: '等待处理', running: '正在处理', idle: '等待后续讨论', replied: '已回复', failed: '回复未完成', cancelled: '已停止', paused: '已暂停', approval: '等待授权或回答', received: '已收到', updated: '安排已更新', 'not-requested': '本条消息无需回复', historical: '保留的历史消息'
};
export const linkedProgressLabel = {running:'原任务进行中',waiting:'原任务等待继续',paused:'原任务已暂停',approval:'原任务等待你处理',blocked:'原任务尚未完成',verified:'原任务已验收',settled:'原任务已收束',cancelled:'原任务已停止'};
export function messageReceiptText(receipt: MessageReceipt): string {
  const phases = { observing: '正在了解讨论', reviewing: '正在核对讨论结果', considering: '正在阅读并酌情接话', replying: '正在回复', executing: '正在执行' };
  const idle = { 'participation-updated': '等待后续讨论', pass: '暂不补充', defer: '等待其他成员发言', 'waiting-turn': '等待发言', 'source-changed': '已转入更新后的讨论', 'waiting-resource': '等待执行资源', 'waiting-user': '等待你确认后继续', 'waiting-dependency': '等待前置贡献完成', 'later-contribution': '仍有后续贡献待完成' };
  if(receipt.state==='updated'&&receipt.controls?.length) {
    const labels={pause:'已暂停原任务',resume:'已接续原任务',finish:'已结束原任务',retry:'已提交原任务重试',revise:'已调整原安排','cancel-responses':'已撤回指定回应'};
    return [...new Set(receipt.controls.map(control => {
      const work = receipt.linkedWork?.find(link => link.instructionId === control.instructionId);
      return work && (control.action === 'resume' || control.action === 'retry') ? linkedProgressLabel[work.progress] : labels[control.action];
    }))].join('；');
  }
  const label = receipt.state === 'running' && receipt.phase ? phases[receipt.phase]
    : (receipt.state === 'idle' || receipt.state === 'queued') && receipt.reason ? idle[receipt.reason]
    : receipt.state === 'failed' && receipt.phase === 'considering' ? '本次接话未完成'
    : receipt.state === 'failed' && (receipt.phase === 'observing' || receipt.phase === 'reviewing') ? '本次参与检查未完成' : messageReceiptLabel[receipt.state];
  return `${label}${receipt.detail ? `：${receipt.detail}` : ''}`;
}
