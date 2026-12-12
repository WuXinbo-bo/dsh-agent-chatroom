/** The persistence compactor discards raw provider envelopes. Keep only bounded
 * host-owned research receipts, on both the answer and native terminal record. */
export function compactSharedReplyEvidence(value: unknown) {
  const p = value as Record<string, unknown>;
  const receipts = Array.isArray(p.researchReceipts) ? p.researchReceipts.filter((r): r is {id:string;tool:string} =>
    Boolean(r && typeof r.id === 'string' && r.id.length <= 500 && typeof r.tool === 'string' && /^(?:web_?search|web_?fetch|search|fetch)$/i.test(r.tool))
  ).slice(0,200).map(({id,tool})=>({id,tool})) : [];
  return {replyEvidenceVersion:1,replyTools:p.replyTools==='web'?'web':'none',sharedContentOnly:receipts.length===0,
    ...(typeof p.nativeSessionId==='string'?{nativeSessionId:p.nativeSessionId.slice(0,256)}:{}),researchReceipts:receipts,
    ...(typeof p.researchUnavailableReason==='string'?{researchUnavailableReason:p.researchUnavailableReason.slice(0,1000)}:{})};
}
