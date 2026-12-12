export function questionFixtureRows(id: string, epoch = 0, total = 1000) {
  return Array.from({ length: total }, (_, i) => {
    const key = `${id}-e${epoch}-${String(i).padStart(4, '0')}`, createdAt = new Date(Date.UTC(2026, 0, 1, 0, i)).toISOString();
    const text = i % 4 === 0 ? `问题 ${i / 4 + 1}：讨论 ${i} 的设计和边界${i === 40 ? ' 搜索唯一标记' : ''}` : `成员回复 ${i}：先确认事实，再实现最小调整。`;
    return { id: key, createdAt, visibility: 'group' as const, recipients: ['agent'], sessionId: 'agent', kind: i % 4 === 0 ? 'instruction' as const : 'message' as const,
      ...(i % 4 === 0 ? { instruction: { id: key, text, createdAt, references: [], deliveries: [], mode: 'queue' as const, fingerprint: key } } : { message: { id: key, role: 'assistant' as const, text, createdAt } }) };
  });
}
export function questionFixtureMessages(id: string, epoch: number, total: number) { return questionFixtureRows(id, epoch, total).map(row => row.message || { id: row.id, role: 'user' as const, text: row.instruction!.text, createdAt: row.createdAt }); }
