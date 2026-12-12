/** The raw native call ID is already accepted by Meta-Code's evidence validator.
 * Supply its exact spelling through DSH's logged post-tool context channel;
 * neither model prose nor a reconstructed shell fragment becomes evidence. */
export function toolEvidenceNote(callId: string): string {
  return `本项原生工具调用 ID：${JSON.stringify(callId)}。result.checks[].evidence 引用本项真实调用 ID，不附加 file:路径、command:片段或输出；失败或取消的调用不能作为成功证据。按实际输出核对 acceptance，调用成功不代表条件通过。有 result 合同的执行结束时须在最终回答文本的 <team_update> 中提交完整 result，不能只给公开正文。不要为补交付重复执行工具；本记录不扩大权限。`;
}
