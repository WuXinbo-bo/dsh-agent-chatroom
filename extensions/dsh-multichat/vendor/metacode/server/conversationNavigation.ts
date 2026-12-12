import type { Express } from 'express';
import type { Message, Session } from './workbench/types.js';
import { redactTaskText } from './tasks/context.js';

import type { QuestionAnchor, QuestionIndex, ReadingPage, NavigationRow } from './conversationNavigationTypes.js';
export type { QuestionAnchor, QuestionIndex, ReadingPage, NavigationRow } from './conversationNavigationTypes.js';
import type {} from './auth.js';

const integer = (value: unknown, fallback: number, max: number) => typeof value === 'string' && /^\d+$/.test(value) ? Math.min(max, Number(value)) : fallback;
export const messagePosition = (index: number) => String(index).padStart(12, '0');
export function assertReadingEpoch(input: Record<string, unknown>, epoch: number) {
  if (input.epoch !== undefined && String(input.epoch) !== String(epoch)) throw new Error('对话已编辑，请重新选择消息');
}
export function questionIndex(questions: Omit<QuestionAnchor, 'ordinal'>[], input: Record<string, unknown>, conversationEpoch: number): QuestionIndex {
  assertReadingEpoch(input, conversationEpoch);
  const full = questions.map((question, ordinal) => ({ ...question, ordinal, text: redactTaskText(question.text).replace(/\s+/g, ' ').trim() || '附件消息' }));
  const all = full.map(question => ({ ...question, text: question.text.slice(0, 240) }));
  const query = typeof input.q === 'string' ? input.q.trim().slice(0, 200).toLocaleLowerCase() : '';
  const matches = query ? all.filter((_, index) => full[index].text.toLocaleLowerCase().includes(query)) : all;
  const limit = integer(input.limit, 60, 100) || 60;
  const offset = Math.min(matches.length, integer(input.offset, Math.max(0, matches.length - limit), matches.length));
  const marks = all.length <= 64 ? all : Array.from({ length: 64 }, (_, index) => all[Math.round(index * (all.length - 1) / 63)]);
  return { conversationEpoch, total: all.length, matched: matches.length, offset, limit, questions: matches.slice(offset, offset + limit), marks, hasMore: offset + limit < matches.length };
}

/** Bounded contiguous window. Budgeting must retain the selected anchor, even for a long answer. */
export function readingPage<T>(rows: NavigationRow<T>[], input: Record<string, unknown>, conversationEpoch: number, present: (item: T) => T = item => item): ReadingPage<T> {
  assertReadingEpoch(input, conversationEpoch);
  const size = integer(input.limit, 80, 100) || 80;
  let start: number, end: number, anchor: number;
  if (typeof input.around === 'string') {
    anchor = rows.findIndex(row => row.id === input.around);
    if (anchor < 0) throw new Error('这条消息已不在当前对话中');
    start = Math.max(0, anchor - Math.floor(size / 4)); end = Math.min(rows.length, start + size);
  } else if (typeof input.before === 'string') {
    end = rows.findIndex(row => row.position >= String(input.before)); if (end < 0) end = rows.length;
    start = Math.max(0, end - size); anchor = Math.max(start, end - 1);
  } else if (typeof input.after === 'string') {
    start = rows.findIndex(row => row.position > String(input.after)); if (start < 0) start = rows.length;
    end = Math.min(rows.length, start + size); anchor = start;
  } else { end = rows.length; start = Math.max(0, end - size); anchor = Math.max(start, end - 1); }
  const cache = new Map<number, T>();
  const item = (index: number) => { if (!cache.has(index)) cache.set(index, present(rows[index].item)); return cache.get(index)!; };
  if (end > start) {
    let low = anchor, high = anchor + 1, bytes = Buffer.byteLength(JSON.stringify(item(anchor))), left = true, right = true;
    while ((left && low > start) || (right && high < end)) {
      if (left && low > start) { const cost = Buffer.byteLength(JSON.stringify(item(low - 1))); if (bytes + cost <= 2 * 1024 * 1024) { bytes += cost; low--; } else left = false; }
      if (right && high < end) { const cost = Buffer.byteLength(JSON.stringify(item(high))); if (bytes + cost <= 2 * 1024 * 1024) { bytes += cost; high++; } else right = false; }
    }
    start = low; end = high;
  }
  const chosen = rows.slice(start, end);
  return { conversationEpoch, items: chosen.map((_, index) => item(start + index)), positions: Object.fromEntries(chosen.map(row => [row.id, row.position])), before: chosen[0]?.position, after: chosen.at(-1)?.position, hasBefore: start > 0, hasAfter: end < rows.length };
}

/** Registered through the existing collaboration boundary; does not touch Provider/index wiring. */
export function registerSessionNavigationRoutes(app: Express, ports: { sessionById: (id: string, owner: string) => Session | null | undefined; presentMessage?: (message: Message) => Message }) {
  app.get('/api/sessions/:id/conversation-navigation', (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    if (!req.authUser) return res.status(401).json({ error: '需要本地会话权限' });
    const session = ports.sessionById(String(req.params.id), req.authUser.id);
    if (!session) return res.status(404).json({ error: '任务不存在' });
    try {
      const epoch = session.conversationEpoch || 0;
      const rows = session.messages.map((item, index) => ({ id: item.id, position: messagePosition(index), item }));
      if (req.query.mode === 'window') return res.json(readingPage(rows, req.query, epoch, ports.presentMessage));
      return res.json(questionIndex(rows.filter(row => row.item.role === 'user').map(row => ({ id: row.id, position: row.position, text: row.item.text, createdAt: row.item.createdAt })), req.query, epoch));
    } catch (error) { return res.status(409).json({ error: error instanceof Error ? error.message : String(error) }); }
  });
}
