/** Display-only prose. The native result is left intact for protocol validation. */
export function groupReplyText(raw: string) {
  let text = raw.replace(/<(team_update|team_decision)>[\s\S]*?(?:<\/\1>|$)/g, '')
    .replace(/<team_finish\s*\/>/g, '');
  // A stream may stop halfway through an opening control tag. Hold that suffix
  // until the following chunk distinguishes protocol from ordinary prose.
  const start = text.lastIndexOf('<');
  if (start >= 0 && ['<team_update>', '<team_decision>', '<team_finish/>', '<team_finish />'].some(tag => tag.startsWith(text.slice(start)))) text = text.slice(0, start);
  return text.trim();
}
