/** Presentation identities are independent of providers, models and display names. */
export const MEMBER_AVATARS = [
  { id: 'sprout', name: '芽芽', color: '#dcefe6' },
  { id: 'horn', name: '角角', color: '#fae3d6' },
  { id: 'star', name: '星团', color: '#fff0bc' },
  { id: 'fuzz', name: '毛球', color: '#dce5ef' },
  { id: 'jelly', name: '果冻', color: '#ece2f5' },
  { id: 'bubble', name: '泡泡', color: '#dff0f7' },
  { id: 'bean', name: '豆豆', color: '#e6efce' },
  { id: 'curl', name: '绒角', color: '#f3e8d7' },
  { id: 'cloud', name: '云朵', color: '#e5edf2' },
  { id: 'ears', name: '耳耳', color: '#f8dfe8' },
] as const;
export type MemberAvatarId = typeof MEMBER_AVATARS[number]['id'];
export type MemberAvatarAssignments = Record<string, MemberAvatarId>;
const known = new Set<string>(MEMBER_AVATARS.map(avatar => avatar.id));
export const memberAvatarKey = (scope: string) => `dsh-multichat:member-avatars:v1:${scope}`;

export function memberAvatarIndex(id: string) {
  let hash = 2166136261;
  for (const char of id) {
    hash ^= char.codePointAt(0)!;
    hash = Math.imul(hash, 16777619);
  }
  return (hash >>> 0) % MEMBER_AVATARS.length;
}

export function parseMemberAvatars(raw: string | null): MemberAvatarAssignments {
  try {
    const value: unknown = JSON.parse(raw || 'null');
    if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
    return Object.fromEntries(Object.entries(value).filter((entry): entry is [string, MemberAvatarId] =>
      typeof entry[1] === 'string' && known.has(entry[1])));
  } catch { return {}; }
}

/** Existing assignments survive reordering, removal, renaming and model changes. */
export function assignMemberAvatars(memberIds: readonly string[], saved: MemberAvatarAssignments = {}): MemberAvatarAssignments {
  const result = { ...saved };
  const used = new Set(memberIds.map(id => saved[id]).filter(Boolean));
  for (const id of memberIds) {
    if (Object.hasOwn(result, id)) continue;
    const start = memberAvatarIndex(id);
    let avatar: MemberAvatarId = MEMBER_AVATARS[start].id;
    for (let offset = 0; offset < MEMBER_AVATARS.length; offset++) {
      const candidate = MEMBER_AVATARS[(start + offset) % MEMBER_AVATARS.length].id;
      if (!used.has(candidate)) {
        avatar = candidate;
        break;
      }
    }
    Object.defineProperty(result, id, { value: avatar, enumerable: true, configurable: true, writable: true });
    used.add(avatar);
  }
  return result;
}
