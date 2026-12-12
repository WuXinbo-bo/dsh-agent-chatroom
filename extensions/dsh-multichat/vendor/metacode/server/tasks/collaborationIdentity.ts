import crypto from "node:crypto";
export const collaborationDeliveryId = (taskId: string, instructionId: string, sessionId: string) =>
  `collab:${crypto.createHash("sha256").update(`${taskId}:${instructionId}:${sessionId}`).digest("hex")}`;
