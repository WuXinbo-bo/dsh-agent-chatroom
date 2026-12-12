import type { CollaborationRequest } from '../../vendor/metacode/src/collaboration/useTaskCollaboration.js';

export async function openMemberSession(request: CollaborationRequest, memberId: string, open: (id: string) => void) {
  const value = await request<{ sessionId: string }>(`/api/multichat/members/${encodeURIComponent(memberId)}/native`);
  open(value.sessionId);
}

export async function openRoomSession(request: CollaborationRequest, roomId: string, open: (id: string) => void) {
  const value = await request<{ sessionId: string }>(`/api/multichat/rooms/${encodeURIComponent(roomId)}/open`, { method: 'POST' });
  open(value.sessionId);
}

export async function openBranchRoom(request: CollaborationRequest, memberId: string, open: (id: string) => void) {
  const value = await request<{ sessionId: string }>(`/api/multichat/members/${encodeURIComponent(memberId)}/room`, { method: 'POST' });
  open(value.sessionId);
}
