/** Keep whole recent records where possible. Retain the provenance at the start
 * of an oversized record as well as its conclusion; originals stay in the ledger. */
export function recentRoomContext(records: string[], budget: number, include?: (index:number,extent:'full'|'excerpt')=>void) {
  const parts: string[] = [];
  const notice = '[较早内容已省略，原文保留在群聊记录中]';
  let remaining = budget - notice.length - 1;
  for (let i = records.length - 1; i >= 0; i--) {
    const entry = records[i];
    if (entry.length + 2 > remaining) {
      if (!parts.length) {
        const head = Math.min(400, Math.floor(remaining / 2));
        include?.(i,'excerpt');
        parts.unshift(entry.slice(0, head) + '…' + entry.slice(-(remaining - head - 1)));
      }
      parts.unshift(notice);
      break;
    }
    include?.(i,'full');
    parts.unshift(entry);
    remaining -= entry.length + 2;
  }
  return parts.join('\n\n');
}
