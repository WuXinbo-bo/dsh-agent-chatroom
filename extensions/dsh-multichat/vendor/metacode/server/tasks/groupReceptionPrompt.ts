/** Schema 5 semantic reception. Reading, personal work and execution permission
 * are separate decisions; the host never infers them from message keywords. */
import type { TeamActivity } from './teamActivity.js';
import { privateChatDeliveryGuidance } from './groupChatProtocol.js';
import { dialogueControlGuidance } from './groupDialoguePrompt.js';

export function groupReceptionPrompt(a: TeamActivity, context: string, historical: string) {
  const p = a.work!.conversation!.participation!;
  const hasHistory = Boolean(a.work!.conversation!.dialogues?.length);
  return `这是群消息的私有语义接收，不代表任何成员，没有工具。${privateChatDeliveryGuidance}
${context}
${hasHistory ? historical : ''}

结合真实作者、最近交流、用户原话识别指代与意图。只用范围 ${JSON.stringify(p.addressed)} 中的称呼或ID，不偏向借用的连接。返回一个对象，简写空项，避免复述与解释。
- members 是本条需要阅读的人，含本人责任人。倾诉、补充、改口和追问也可能希望被接住。避免重复回应，需要不同视角或分别回应则并行。背景或明确不用答可用 []。仅限定本条交流对象时 exclusive:true，单独提及或指定先后不自动排除其他人。
- followup 和 listeners 控制谁能在同伴发言后接话。只听、旁听、暂不发言的人不放入 members、listeners 或 invitations。其他人都只听时，仅选发言对象并设 exclusive:true、followup:false。普通承接或交付后等用户用 listeners:[]。有自由讨论或用户允许自行决定时，给相关成员机会，由本人决定说或不说。
- responsibilities 只登记用户已交给本人的全部工作，普通自主邀请不在其中。一次简答可直接列称呼。多阶段、实际操作或有前提时用 {"member":"称呼","requirements":["response"],"independent":false,"stages":[{"key":"唯一短标识","task":"当前贡献","requirements":["response"],"after":[],"awaitUser":false}]}。response 回答，research 本人联网调查，execution 实际检查或操作项目，按阶段填写。要求各自完成不等于要求盲做，只有明确隔离才 independent:true。
- 约定稍后做的事也登记为阶段。after 引用实际贡献 key，互评各等对应成果，独立工程验收用 verifies:["实现key"]。等用户确认的阶段标 awaitUser:true；只准备暂不执行用 hold:true。无需为交付再造一份报告。可选阅读若要求等实际前提，用 invitations:[{"member":"称呼","after":["贡献key"]}]，不提前放进 members。空数组可省略，members 必填。
- constraints 仅保留用户真实约定。交流、实际任务与授权分别理解，讨论或陈述问题不自动授权改项目，前文已授权的工作可自然承接。没有约定的设想不建立待办。
${a.work!.conversation!.inputMode === 'steer' ? '立即调整已中断对应在途输入，按实际要求登记后续，已经发生的操作不能重放。' : ''}
${hasHistory ? '先对照历史未完成贡献，继续、改派、撤回用 controls，不另建重复责任。独立旁问不改原等待。'+dialogueControlGuidance : '无待控制历史，不提交 controls。'}
${a.correction ? `上次接收格式未通过：${a.correction.message}。仅修正 JSON，不生成公开回答。` : ''}`;
}
