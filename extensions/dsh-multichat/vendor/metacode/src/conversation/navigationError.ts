/** Never render proxy HTML/stack traces or an unbounded transport error in the chat. */
export function navigationError(error: unknown) {
  const text = error instanceof Error ? error.message : String(error);
  return /<!doctype|<html|<pre|\n\s*at\s/i.test(text) ? '导航暂时不可用，请稍后重试' : text.slice(0, 180) || '历史消息暂时无法读取';
}
