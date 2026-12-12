/** Shared by routing and the composer; whitespace does not change a member's identity. */
export const normalizeMemberName = (text: string) => text.normalize('NFKC').replace(/\s/g, '').toLowerCase()
    .replace(/[一二三四五六七八九十](?=号)/g, digit => String('一二三四五六七八九十'.indexOf(digit) + 1));
export function memberAliases(label: string) {
    const name = normalizeMemberName(label);
    const number = name.match(/(?:^|[^\d])([1-9]\d*)号$/)?.[1];
    return [...new Set([name, ...(number ? [`${number}号`] : [])])];
}
/** Return a target only if its longest matching alias identifies exactly one real member. */
export function resolveTeamTarget(text: string, members: Array<{
    sessionId: string;
    label: string;
}>) {
    const normalized = normalizeMemberName(text.match(/(?:让|换|请)\s*(.+?)(?:回应|回答|主持|当|做)/)?.[1] || text);
    const matches = members.flatMap(m => memberAliases(m.label).filter(alias => /^\d+号$/.test(alias) ? new RegExp(`(?<!\\d)${alias}`).test(normalized) : normalized.includes(alias)).map(alias => ({ id: m.sessionId, length: alias.length })));
    const longest = Math.max(0, ...matches.map(m => m.length));
    const ids = [...new Set(matches.filter(m => m.length === longest).map(m => m.id))];
    if (ids.length > 1)
        throw new Error('成员称呼不明确，请使用完整的独立称呼');
    return ids[0];
}
