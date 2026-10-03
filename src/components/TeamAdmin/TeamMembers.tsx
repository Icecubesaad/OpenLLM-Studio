import { useState } from 'react';
import { listTeamMembers, inviteTeamMember, revokeSeat, updateMemberRole } from '../../lib/tauri';
import { useAppStore } from '../../store/appStore';
import { useLicenseSnapshot } from '../../hooks/useLicenseSnapshot';
import { UNLIMITED_SEATS } from '../../lib/licenseState';
import { openExternalUrl } from '../../lib/coding/tauri';
import { isLikelyEmail } from '../../lib/enterpriseIpc';
import { SUPPORT_EMAIL } from '../LicenseActivation';
import type { TeamMember, TeamRole } from '../../lib/types';
import {
  Button,
  ConfirmDialog,
  Field,
  Notice,
  PageHeader,
  Panel,
  Select,
  StatusPill,
  TableShell,
  TextInput,
  errorMessage,
  tdClass,
  thClass,
} from '../settings/SettingsKit';
import { DataState, explainAdminError, shortDate, useAdminData } from './teamKit';

const ROLES: TeamRole[] = ['admin', 'member', 'viewer'];
const ROLE_LABEL: Record<TeamRole, string> = { admin: 'Admin', member: 'Member', viewer: 'Viewer' };

export function TeamMembers() {
  const addToast = useAppStore((s) => s.addToast);
  const license = useLicenseSnapshot();
  const { data, loading, error, reload } = useAdminData<TeamMember[]>(() => listTeamMembers());
  const members = data ?? [];
  const [showInvite, setShowInvite] = useState(false);
  const [inviteName, setInviteName] = useState('');
  const [inviteEmail, setInviteEmail] = useState('');
  const [inviteRole, setInviteRole] = useState<TeamRole>('member');
  const [inviting, setInviting] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const [pendingRevoke, setPendingRevoke] = useState<TeamMember | null>(null);
  const [revoking, setRevoking] = useState(false);

  const active = members.filter((m) => m.status === 'active').length;
  const invited = members.filter((m) => m.status === 'invited').length;
  const seatLimit = license.snapshot?.seatLimit ?? null;
  const limited = seatLimit !== null && seatLimit < UNLIMITED_SEATS;
  const seatsFull = limited && members.length >= (seatLimit as number);
  const emailInvalid = inviteEmail.trim() !== '' && !isLikelyEmail(inviteEmail.trim());

  const resetInvite = () => {
    setShowInvite(false);
    setInviteName('');
    setInviteEmail('');
    setInviteRole('member');
  };

  const handleInvite = async () => {
    if (!inviteEmail.trim() || emailInvalid) return;
    setInviting(true);
    setActionError(null);
    try {
      await inviteTeamMember({ email: inviteEmail.trim(), name: inviteName.trim() || undefined, role: inviteRole });
      addToast(`Invited ${inviteEmail.trim()}`, 'success');
      resetInvite();
      await reload();
    } catch (e) {
      setActionError(explainAdminError(errorMessage(e)));
    } finally {
      setInviting(false);
    }
  };

  const handleRole = async (m: TeamMember, role: TeamRole) => {
    setActionError(null);
    try {
      await updateMemberRole({ member_id: m.id, role });
      addToast(`${m.name} is now ${ROLE_LABEL[role].toLowerCase()}`, 'success');
    } catch (e) {
      setActionError(explainAdminError(errorMessage(e)));
    }
    await reload();
  };

  const handleRevoke = async () => {
    if (!pendingRevoke) return;
    setRevoking(true);
    setActionError(null);
    try {
      await revokeSeat(pendingRevoke.id);
      addToast(`Removed ${pendingRevoke.name}`, 'success');
      setPendingRevoke(null);
      await reload();
    } catch (e) {
      setActionError(explainAdminError(errorMessage(e)));
      setPendingRevoke(null);
    } finally {
      setRevoking(false);
    }
  };

  return (
    <div>
      <PageHeader
        title="Members"
        description={
          <>
            {active} active, {invited} pending
            {limited ? (
              <>
                {' · '}
                <span className="tabular-nums">
                  {members.length} of {seatLimit} seats used
                </span>
              </>
            ) : null}
            . Admins can invite and remove members and change roles.
          </>
        }
        action={
          <Button variant="primary" onClick={() => setShowInvite(true)} disabled={seatsFull}>
            Invite a member
          </Button>
        }
      />

      {seatsFull && (
        <div className="mb-4">
          <Notice
            tone="warn"
            title="All seats are in use"
            action={
              <Button size="sm" onClick={() => openExternalUrl(`mailto:${SUPPORT_EMAIL}?subject=${encodeURIComponent('Add seats to my team license')}`)}>
                Ask for more seats
              </Button>
            }
          >
            Your license includes {seatLimit} seats and all are taken, including pending invites. Remove a member or add seats to invite more people.
          </Notice>
        </div>
      )}

      {actionError && (
        <div className="mb-4">
          <Notice tone="danger" title="That didn’t go through">
            {actionError}
          </Notice>
        </div>
      )}

      {showInvite && (
        <div className="mb-5">
          <Panel>
            <div className="grid gap-4 md:grid-cols-[1fr_1fr_160px]">
              <Field label="Name" htmlFor="invite-name" hint="Optional.">
                <TextInput id="invite-name" value={inviteName} onChange={(e) => setInviteName(e.target.value)} placeholder="Alice" autoFocus />
              </Field>
              <Field label="Email" htmlFor="invite-email" error={emailInvalid ? 'Enter an email like alice@company.com.' : null}>
                <TextInput
                  id="invite-email"
                  type="email"
                  value={inviteEmail}
                  onChange={(e) => setInviteEmail(e.target.value)}
                  onKeyDown={(e) => e.key === 'Enter' && void handleInvite()}
                  placeholder="alice@company.com"
                  aria-invalid={emailInvalid ? true : undefined}
                />
              </Field>
              <Field label="Role" htmlFor="invite-role">
                <Select id="invite-role" value={inviteRole} onChange={(e) => setInviteRole(e.target.value as TeamRole)} className="w-full">
                  {ROLES.map((r) => (
                    <option key={r} value={r}>
                      {ROLE_LABEL[r]}
                    </option>
                  ))}
                </Select>
              </Field>
            </div>
            <div className="mt-4 flex gap-2">
              <Button variant="primary" onClick={() => void handleInvite()} disabled={!inviteEmail.trim() || emailInvalid} loading={inviting}>
                Send invite
              </Button>
              <Button variant="ghost" onClick={resetInvite} disabled={inviting}>
                Cancel
              </Button>
            </div>
          </Panel>
        </div>
      )}

      <DataState
        loading={loading}
        error={error}
        onRetry={() => void reload()}
        hasData={data !== null}
        empty={data !== null && members.length === 0}
        emptyTitle="No members yet"
        emptyDescription="Invite the people who should use your shared models and sessions."
        emptyAction={
          <Button variant="primary" onClick={() => setShowInvite(true)}>
            Invite a member
          </Button>
        }
      >
        <TableShell caption="Team members">
          <thead>
            <tr className="border-b border-[rgba(214,228,243,0.07)]">
              <th className={thClass}>Member</th>
              <th className={thClass}>Role</th>
              <th className={thClass}>Status</th>
              <th className={thClass}>Joined</th>
              <th className={`${thClass} text-right`}>
                <span className="sr-only">Actions</span>
              </th>
            </tr>
          </thead>
          <tbody className="divide-y divide-[rgba(214,228,243,0.06)]">
            {members.map((m) => (
              <tr key={m.id}>
                <td className={tdClass}>
                  <p className="font-medium text-[#eef3f8]">{m.name}</p>
                  <p className="text-[12px] text-[#8d9cac]">{m.email}</p>
                </td>
                <td className={tdClass}>
                  <Select
                    value={m.role}
                    aria-label={`Role for ${m.name}`}
                    onChange={(e) => void handleRole(m, e.target.value as TeamRole)}
                    className="w-[120px]"
                  >
                    {ROLES.map((r) => (
                      <option key={r} value={r}>
                        {ROLE_LABEL[r]}
                      </option>
                    ))}
                  </Select>
                </td>
                <td className={tdClass}>
                  <StatusPill tone={m.status === 'active' ? 'ok' : m.status === 'invited' ? 'warn' : 'danger'}>
                    {m.status === 'invited' ? 'Invite pending' : m.status === 'active' ? 'Active' : m.status}
                  </StatusPill>
                </td>
                <td className={`${tdClass} tabular-nums text-[#8d9cac]`}>{shortDate(m.joined_at)}</td>
                <td className={`${tdClass} text-right`}>
                  <Button variant="ghost" size="sm" onClick={() => setPendingRevoke(m)} aria-label={`Remove ${m.name}`}>
                    Remove
                  </Button>
                </td>
              </tr>
            ))}
          </tbody>
        </TableShell>
      </DataState>

      <ConfirmDialog
        open={pendingRevoke !== null}
        title={`Remove ${pendingRevoke?.name ?? 'this member'}?`}
        description="They lose access to shared models and sessions and free up a seat. You can invite them again later."
        confirmLabel="Remove member"
        busy={revoking}
        onConfirm={() => void handleRevoke()}
        onCancel={() => !revoking && setPendingRevoke(null)}
      />
    </div>
  );
}
