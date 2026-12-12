import './group-styles.js';
import { useCallback, useLayoutEffect, useMemo, useState, type ReactNode } from 'react';
import { PanelRightClose, PanelRightOpen } from 'lucide-react';
import type { SessionId } from '@deepseek-ai/dsh-session/types';
import { TaskCollaborationPanel } from '../../vendor/metacode/src/collaboration/TaskCollaborationPanel.js';
import { LazyMarkdownBody } from '../../vendor/metacode/src/components/LazyMarkdownBody.js';
import type { ProviderControlSnapshot } from '../../vendor/metacode/src/providers/types.js';
import { request } from './transport.js';
import { GroupLoading } from './mode-switch.js';
import { useSessionOwnership } from './room-access.js';
import { openBranchRoom, openMemberSession } from './navigation.js';
import { MemberAvatar, renderUserAvatar, useMemberAvatars } from './member-avatar.js';
import { MEMBER_AVATARS } from './member-avatars.js';
import type { MemberPresetLibrary, MemberTemplate } from '../../vendor/metacode/src/collaboration/MemberConfigurationForm.js';

/**
 * Provider snapshot the room surfaces need. A room renders native DSH members
 * only, so this describes the current DSH connection rather than one external
 * provider per member.
 */
const provider: ProviderControlSnapshot = {
  schemaVersion: 1,
  providerId: 'dsh',
  identity: { displayName: 'DSH', shortName: 'DSH', description: '使用当前 DSH 模型连接', icon: 'users', accent: 'currentColor', transport: 'native', enhanced: true },
  lifecycle: { stage: 'ready', installed: true, runtimeAvailable: true, version: 'DSH', source: 'runtime', managed: true, updating: false, message: '使用 DSH 执行底座' },
  connection: { profileId: 'dsh', profileName: 'DSH', profileCount: 1, authMode: 'native', status: 'ready', lastCheckedAt: '', latencyMs: 0, message: '群成员会分别验证所选模型' },
  capabilities: {
    sessions: { create: true, resume: true, fork: true },
    execution: { stream: true, cancel: true, steer: true },
    workspace: { read: true, write: true },
    tools: { shell: true, web: true, mcp: true },
    delegation: { worker: false, nativeSubagents: false },
    workflow: { planner: false, worker: false },
    configuration: { models: true, reasoningEffort: true, reasoningEffortValues: [], permissionProfile: true },
  },
  operations: { setDefault: false, testConnection: true, discoverModels: true, selectModel: true, authenticate: false, manageProfiles: false, dynamicSessionConfig: true },
  configuration: { scope: 'session', modelSource: 'adapter', model: '', reasoning: { type: 'none' }, fields: [], sessionOptions: [] },
  isDefault: true,
};

/**
 * Group surface rendered inside the conversation flow. It owns no page
 * chrome. The Meta-Code panel owns its composer and timeline; the containing
 * View temporarily takes over DSH's native composer seat.
 */
export function GroupView({ sessionId, root, onOpenMember, onOpenBranch }: {
  sessionId: SessionId;
  root: string | undefined;
  onOpenMember?: (nativeSessionId: string) => void;
  onOpenBranch?: (hostSessionId: string) => void;
}) {
  const [appearances, setAppearances] = useState<Record<string,string>>({});
  const [toolbar, setToolbar] = useState<HTMLDivElement | null>(null);
  const [memberRail, setMemberRail] = useState<HTMLDivElement | null>(null);
  const [membership, setMembership] = useState<{ roomId: string; ids: string[] }>();
  const [surface, setSurface] = useState<HTMLElement | null>(null);
  const [host, setHost] = useState<HTMLDivElement | null>(null);
  const [width, setWidth] = useState(1000);
  const [railPreference, setRailPreference] = useState<'auto' | 'compact' | 'expanded'>(() => {
    try {
      const value = localStorage.getItem('dsh-multichat:member-rail');
      return value === 'compact' || value === 'expanded' ? value : 'auto';
    } catch { return 'auto'; }
  });
  const [memberError, setMemberError] = useState('');
  const attach = useCallback(() => {}, []);
  const memberPresets = useMemo<MemberPresetLibrary>(()=>({
    list:async signal=>(await request<{presets:MemberTemplate[]}>('/api/multichat/member-presets',{signal})).presets,
    save:(value,id)=>request<MemberTemplate>(`/api/multichat/member-presets${id?`/${encodeURIComponent(id)}`:''}`,{method:id?'PATCH':'POST',body:JSON.stringify(value)}),
    remove:async id=>{await request(`/api/multichat/member-presets/${encodeURIComponent(id)}`,{method:'DELETE'});},
  }),[]);
  const memberAvatarOptions=useMemo(()=>MEMBER_AVATARS.map(avatar=>({id:avatar.id,label:avatar.name,preview:<MemberAvatar id={avatar.id} size={28}/>})),[]);
  const {value, loading, error, retry}=useSessionOwnership(sessionId);
  const room=value?.kind==='room' && !value.room?.archivedAt ? value.room : undefined;
  const memberIds = membership && membership.roomId === room?.id ? membership.ids : room?.memberIds || [];
  const renderMemberAvatar = useMemberAvatars(room?.id || sessionId, memberIds, appearances);
  const updateMembership = useCallback((ids: string[]) => {
    if (!room) return;
    setMembership(current => current?.roomId === room.id && current.ids.join('\u0000') === ids.join('\u0000')
      ? current : { roomId: room.id, ids });
  }, [room?.id]);
  useLayoutEffect(() => {
    if (!surface) return;
    const measure = () => setWidth(surface.clientWidth);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(surface);
    return () => observer.disconnect();
  }, [surface]);
  const compact = railPreference === 'compact' || (railPreference === 'auto' && width < 900);
  const toggleRail = () => {
    const value = compact ? 'expanded' : 'compact';
    setRailPreference(value);
    try {
      localStorage.setItem('dsh-multichat:member-rail', value);
    } catch { /* Layout still works without storage. */ }
  };
  const providers = useMemo(() => [provider], []);
  const renderMessage = useCallback((text: string): ReactNode => <LazyMarkdownBody text={text} workspaceRoot={root} />, [root]);

  const removeMember = useCallback(async (memberId: string) => {
    await request(`/api/multichat/members/${encodeURIComponent(memberId)}/remove`, { method: 'POST', body: '{}' });
  }, []);
  const openMember = useCallback((memberId: string) => {
    setMemberError('');
    void openMemberSession(request, memberId, id => onOpenMember?.(id))
      .catch(failure => setMemberError(failure instanceof Error ? failure.message : String(failure)));
  }, [onOpenMember]);
  const openBranch = useCallback(async (memberId: string) => {
    await openBranchRoom(request, memberId, id => onOpenBranch?.(id));
  }, [onOpenBranch]);

  if (loading && !room) return <GroupLoading/>;
  if (!room) return <div className="dsh-multichat dsh-multichat-loading" role="status">
    {error || '此会话没有可打开的群聊'}
    {error && <button type="button" onClick={retry}>重试</button>}
  </div>;

  return <section ref={setSurface} className="dsh-multichat dsh-multichat-group" aria-label={room.title}>
    <div className="dsh-multichat-group-layout" data-compact={compact} data-narrow={width < 640}>
      <aside className="dsh-multichat-member-rail" aria-label="群聊成员中心">
        <header className="dsh-multichat-rail-header">
          <div className="dsh-multichat-rail-heading">
            <strong title={room.title}>{room.title}</strong>
            <small>{memberIds.length} 位成员</small>
          </div>
          <button
            type="button"
            className="dsh-multichat-rail-toggle"
            title={compact ? '展开群聊侧栏' : '收起群聊侧栏'}
            aria-label={compact ? '展开群聊侧栏' : '收起群聊侧栏'}
            aria-expanded={!compact}
            aria-controls="dsh-multichat-member-list"
            onClick={toggleRail}
          >{compact ? <PanelRightOpen size={16} /> : <PanelRightClose size={16} />}</button>
        </header>
        <div className="dsh-multichat-rail-members" id="dsh-multichat-member-list" ref={setMemberRail} />
        <div className="dsh-multichat-group-toolbar" ref={setToolbar} />

      </aside>
      {width < 640 && !compact && <button
        type="button"
        className="dsh-multichat-rail-dismiss"
        aria-label="收起群聊侧栏"
        onClick={toggleRail}
      />}
      <div className="dsh-multichat-group-body">
        {(error || memberError) && <p className="dsh-multichat-error" role="alert">{error || memberError}</p>}
        <div className="dsh-multichat-group-stream" ref={setHost} />
      </div>
      <TaskCollaborationPanel
        key={room.id}
        keepGroupVisible
        showActivityControls={false}
        source={{ sessionId: room.anchorId, taskId:room.taskId }}
        cacheKey={`dsh:${room.id}`}
        open={false}
        unifiedMembers
        memberPresets={memberPresets}
        memberAvatarOptions={memberAvatarOptions}
        onMemberAppearancesChange={setAppearances}
        onMemberEditorOpen={()=>{if(width<640)setRailPreference('compact');}}
        host={host}
        toolbar={toolbar}
        memberRail={memberRail}
        renderMemberAvatar={renderMemberAvatar}
        renderUserAvatar={renderUserAvatar}
        onMembersChange={updateMembership}
        request={request}
        providers={providers}
        workspaceId={room.id}
        renderMessage={renderMessage}
        onTogglePanel={attach}
        onOpenSession={openMember}
        onGroupVisibilityChange={() => {}}
        onChanged={() => {}}
        onClose={attach}
        onBranchCreated={openBranch}
        onRemoveMember={removeMember}
      />
    </div>
  </section>;
}
