import { useCallback, useEffect, useMemo } from 'react';
import type { CSSProperties } from 'react';
import {
  MEMBER_AVATARS,
  assignMemberAvatars,
  memberAvatarIndex,
  memberAvatarKey,
  parseMemberAvatars,
  type MemberAvatarId,
} from './member-avatars.js';
import sprout from './assets/avatars/sprout.webp';
import horn from './assets/avatars/horn.webp';
import star from './assets/avatars/star.webp';
import fuzz from './assets/avatars/fuzz.webp';
import jelly from './assets/avatars/jelly.webp';
import bubble from './assets/avatars/bubble.webp';
import bean from './assets/avatars/bean.webp';
import curl from './assets/avatars/curl.webp';
import cloud from './assets/avatars/cloud.webp';
import ears from './assets/avatars/ears.webp';
import protagonist from './assets/avatars/protagonist.webp';

const images: Record<MemberAvatarId, string> = {
  sprout, horn, star, fuzz, jelly, bubble, bean, curl, cloud, ears,
};

export function MemberAvatar({ id, size = 32 }: { id: MemberAvatarId; size?: number }) {
  const avatar = MEMBER_AVATARS.find(candidate => candidate.id === id)!;
  const style = {
    '--member-avatar-size': `${size}px`,
    '--member-avatar-color': avatar.color,
  } as CSSProperties;

  return <span className="dsh-member-avatar" data-avatar={id} style={style} aria-hidden="true">
    <img src={images[id]} alt="" width={size} height={size} draggable={false} />
  </span>;
}

/** One consistent user identity, outside the pool assigned to model members. */
export function UserAvatar({ size = 32 }: { size?: number }) {
  const style = {
    '--member-avatar-size': `${size}px`,
    '--member-avatar-color': '#f5ead7',
  } as CSSProperties;
  return <span className="dsh-member-avatar" data-avatar="protagonist" style={style} aria-hidden="true">
    <img src={protagonist} alt="" width={size} height={size} draggable={false} />
  </span>;
}

export const renderUserAvatar = (size = 32) => <UserAvatar size={size} />;

export function useMemberAvatars(scope: string, memberIds: readonly string[], appearances: Record<string,string> = {}) {
  const identity = memberIds.join('\u0000');
  const appearanceKey=JSON.stringify(appearances);
  const automaticAssignments = useMemo(() => {
    let raw: string | null = null;
    try {
      raw = localStorage.getItem(memberAvatarKey(scope));
    } catch { /* Stable defaults work without browser storage. */ }
    return assignMemberAvatars(memberIds, parseMemberAvatars(raw));
  }, [scope, identity]);
  const assignments=useMemo(()=>({...automaticAssignments,...parseMemberAvatars(appearanceKey)}),[automaticAssignments,appearanceKey]);

  useEffect(() => {
    try {
      localStorage.setItem(memberAvatarKey(scope), JSON.stringify(automaticAssignments));
    } catch { /* Storage is optional. */ }
  }, [scope, automaticAssignments]);

  return useCallback((memberId: string, size = 32) => <MemberAvatar
    id={assignments[memberId] || MEMBER_AVATARS[memberAvatarIndex(memberId)].id}
    size={size}
  />, [assignments]);
}
