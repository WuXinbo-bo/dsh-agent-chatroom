import type { MemberRecord, RoomRecord } from '../shared/contracts.js';

/** Group identities never go directly into the native Session navigator. */
export class RoomNavigation {
  private readonly opening = new Map<string, Promise<string>>();
  constructor(
    private readonly rooms: ReadonlyMap<string, RoomRecord>,
    private readonly members: ReadonlyMap<string, MemberRecord>,
    private readonly create: (sessionId: string, root: string, workspaceId?:string) => Promise<string>,
    private readonly save: (room: RoomRecord) => void,
  ) {}

  roomForMember(memberId: string): RoomRecord {
    const member = this.members.get(memberId);
    const room = member && this.rooms.get(member.roomId);
    if (!room || room.archivedAt) throw new Error('群聊不存在或已归档');
    return room;
  }

  async open(roomId: string): Promise<string> {
    const room = this.rooms.get(roomId);
    if (!room || room.archivedAt) throw new Error('群聊不存在或已归档');
    if (room.hostSessionId) return room.hostSessionId;
    const pending = this.opening.get(roomId);
    if (pending) return pending;
    // A retry after a crash reuses the same blank host Session.
    const expected = `multichat-room-${room.id}`;
    const work = this.create(expected, room.root, room.nativeWorkspaceId).then(sessionId => {
      if (sessionId !== expected) throw new Error('群聊入口会话已被占用，请检查原会话');
      room.hostSessionId = sessionId;
      try { this.save(room); }
      catch (error) { delete room.hostSessionId; throw error; }
      return sessionId;
    });
    this.opening.set(roomId, work);
    try { return await work; }
    finally { this.opening.delete(roomId); }
  }
}
