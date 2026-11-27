/** IT admin: seats, SSO/SCIM, access reviews, JIT queue and NHI inventory. */
import { useState } from 'react';
import {
  accessReviewList,
  loadTeamMembers,
  userProfile,
  type TeamMemberView,
  jitApprove,
  jitList,
  loadSsoConfig,
  loadSsoEnforcement,
  nhiList,
  scimStatus,
  type AccessReviewView,
  type JitRequestView,
  type NhiAssetView,
  type ScimStatusView,
  type SsoConfigView,
  type SsoEnforcementView,
} from '../../lib/enterpriseIpc';
import { SETTINGS_TAB_HANDOFF_KEY } from '../../lib/licenseState';
import { Button, errorMessage } from '../settings/SettingsKit';
import {
  DataList,
  EmptyRecords,
  LoadError,
  LoadingLine,
  SimpleTable,
  Subhead,
  ViewHeading,
} from './PersonaBits';
import { daysUntil, formatCount, formatDate } from './personaModel';
import { usePersonaResource } from './usePersonaResource';

/** Land on the Settings surface that owns identity provisioning. */
function openIdentitySettings(): void {
  try {
    sessionStorage.setItem(SETTINGS_TAB_HANDOFF_KEY, 'team');
  } catch {
    // Storage can be unavailable; Settings then opens on its defaults.
  }
  window.dispatchEvent(new CustomEvent('navigate-to-settings'));
}

interface ItAdminData {
  members: TeamMemberView[] | null;
  membersError: string | null;
  sso: SsoEnforcementView | null;
  ssoConfig: SsoConfigView | null;
  ssoError: string | null;
  scim: ScimStatusView | null;
  scimError: string | null;
  reviews: AccessReviewView[] | null;
  reviewsError: string | null;
  jit: JitRequestView[] | null;
  jitError: string | null;
  nhi: NhiAssetView[] | null;
  nhiError: string | null;
}

const loadItAdmin = async (): Promise<ItAdminData> => {
  const [members, sso, ssoConfig, scim, reviews, jit, nhi] = await Promise.allSettled([
    loadTeamMembers(),
    loadSsoEnforcement(),
    loadSsoConfig(),
    scimStatus(),
    accessReviewList(),
    jitList(),
    nhiList(),
  ]);
  const error = (result: PromiseSettledResult<unknown>) =>
    result.status === 'rejected' ? errorMessage(result.reason) : null;
  const value = <T,>(result: PromiseSettledResult<T>): T | null =>
    result.status === 'fulfilled' ? result.value : null;
  return {
    members: value(members), membersError: error(members),
    sso: value(sso), ssoConfig: value(ssoConfig), ssoError: error(sso),
    scim: value(scim), scimError: error(scim),
    reviews: value(reviews), reviewsError: error(reviews),
    jit: value(jit), jitError: error(jit),
    nhi: value(nhi), nhiError: error(nhi),
  };
};

export function ItAdminView() {
  const { data, loading, error, reload } = usePersonaResource(loadItAdmin);
  const [approvingId, setApprovingId] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  const approve = async (id: string) => {
    setApprovingId(id);
    setActionError(null);
    try {
      const profile = await userProfile();
      await jitApprove(id, profile.email || profile.name || 'admin');
      reload();
    } catch (e) {
      setActionError(errorMessage(e));
    } finally {
      setApprovingId(null);
    }
  };

  return (
    <section aria-labelledby="persona-it-title">
      <ViewHeading
        id="persona-it-title"
        title="IT administration"
        description="Seats, identity provisioning and the live access-control queues. Counts come from local records only."
      />

      {loading && <LoadingLine label="Loading IT administration" />}
      {!loading && error && <LoadError label="IT administration" message={error} onRetry={reload} />}

      {data && (
        <>
          <Subhead>Seats</Subhead>
          {data.membersError && <LoadError label="team seats" message={data.membersError} onRetry={reload} />}
          {data.members && (
            <DataList items={[
              { label: 'Provisioned seats', value: formatCount(data.members.length) },
              { label: 'Active members', value: formatCount(data.members.filter((member) => member.status === 'active').length) },
              { label: 'Admins', value: formatCount(data.members.filter((member) => member.role === 'admin').length) },
            ]} />
          )}

          <Subhead>SSO & SCIM</Subhead>
          {data.ssoError && <LoadError label="identity settings" message={data.ssoError} onRetry={reload} />}
          {data.sso && (
            <DataList items={[
              { label: 'SSO enforcement', value: data.sso.enforced ? 'Enforced' : 'Not enforced' },
              { label: 'Valid session', value: data.sso.hasValidSession ? 'Present' : 'Absent' },
              { label: 'Provider', value: data.ssoConfig?.providerName ?? 'Not configured' },
              { label: 'SCIM provisioning', value: data.scim?.enabled ? 'Enabled' : 'Disabled' },
              { label: 'Last SCIM sync', value: data.scim?.lastSyncAt ? formatDate(data.scim.lastSyncAt) : 'Never' },
              { label: 'Last SCIM error', value: data.scim?.lastError ?? 'None' },
            ]} />
          )}
          {data.scimError && <div className="mt-3"><LoadError label="SCIM status" message={data.scimError} onRetry={reload} /></div>}

          <Subhead hint="21-day campaigns. A campaign is created by an admin; votes are recorded locally.">
            Access reviews
          </Subhead>
          {data.reviewsError && <LoadError label="access reviews" message={data.reviewsError} onRetry={reload} />}
          {data.reviews && (
            <SimpleTable
              caption="Access review campaigns"
              columns={[
                { key: 'name', header: 'Campaign', render: (row) => row.campaignName },
                { key: 'due', header: 'Due', render: (row) => formatDate(row.dueAt) },
                { key: 'status', header: 'Status', render: (row) => row.status },
                { key: 'createdBy', header: 'Created by', render: (row) => row.createdBy },
              ]}
              rows={data.reviews}
              rowKey={(row) => row.id}
              empty={
                <EmptyRecords
                  title="No access reviews"
                  description="Create a campaign under Settings → Team & Enterprise → Identity."
                  action={<Button size="sm" className="min-h-11" onClick={openIdentitySettings}>Open identity settings</Button>}
                />
              }
            />
          )}

          <Subhead hint="Requests expire automatically. Approval writes a signed access decision.">
            JIT queue
          </Subhead>
          {actionError && <div className="mb-3"><LoadError label="JIT approval" message={actionError} onRetry={() => setActionError(null)} /></div>}
          {data.jitError && <LoadError label="JIT queue" message={data.jitError} onRetry={reload} />}
          {data.jit && (
            <SimpleTable
              caption="Just-in-time elevation requests"
              columns={[
                { key: 'resource', header: 'Resource', render: (row) => row.resource },
                { key: 'requester', header: 'Requester', render: (row) => row.requester },
                { key: 'status', header: 'Status', render: (row) => row.status },
                { key: 'expires', header: 'Expires', render: (row) => formatDate(row.expiresAt) },
                {
                  key: 'action',
                  header: 'Action',
                  render: (row) => row.status === 'pending' ? (
                    <Button
                      size="sm"
                      className="min-h-11"
                      loading={approvingId === row.id}
                      disabled={approvingId !== null}
                      onClick={() => void approve(row.id)}
                    >
                      Approve
                    </Button>
                  ) : '—',
                },
              ]}
              rows={data.jit}
              rowKey={(row) => row.id}
              empty={<EmptyRecords title="JIT queue is clear" description="No elevation requests are waiting for a decision." />}
            />
          )}

          <Subhead>NHI inventory</Subhead>
          {data.nhiError && <LoadError label="NHI inventory" message={data.nhiError} onRetry={reload} />}
          {data.nhi && (
            <SimpleTable
              caption="Non-human identities"
              columns={[
                { key: 'name', header: 'Agent', render: (row) => row.name },
                { key: 'owner', header: 'Owner', render: (row) => row.owner },
                { key: 'status', header: 'Status', render: (row) => row.status },
                {
                  key: 'expiry',
                  header: 'Expiry',
                  render: (row) => {
                    const days = daysUntil(row.expiresAt, Date.now());
                    return days === null ? formatDate(row.expiresAt) : `${formatDate(row.expiresAt)} (${days} d)`;
                  },
                },
              ]}
              rows={data.nhi}
              rowKey={(row) => row.id}
              empty={<EmptyRecords title="No non-human identities" description="Registered agents and their named owners appear here." />}
            />
          )}
        </>
      )}
    </section>
  );
}
