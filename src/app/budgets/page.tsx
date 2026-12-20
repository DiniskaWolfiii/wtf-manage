import { redirect } from 'next/navigation';
import { fetchKeycloakUser, fetchUserCredentials } from '@/lib/keycloak';
import { getServerAccessToken, getSessionWithPermissions } from '@/lib/server-auth';
import {
  getIdentityDisplayConfig,
  getPortalSettingsForPermissions,
} from '@/lib/settings';
import { PortalShell } from '@/components/PortalShell';

export default async function BudgetsPage() {
  const user = await getSessionWithPermissions();

  if (!user) {
    redirect('/login?callbackUrl=/budgets');
  }

  const canAccessBudgets =
    user.permissions.includes('budget.request') ||
    user.permissions.includes('budget.manage');

  if (!canAccessBudgets) {
    redirect('/profile');
  }

  const accessToken = await getServerAccessToken();
  const [initialProfile, initialSecurity, initialSettings] = await Promise.all([
    fetchKeycloakUser(user.id, accessToken),
    fetchUserCredentials(user.id),
    getPortalSettingsForPermissions(user.permissions),
  ]);
  const identityConfig = getIdentityDisplayConfig();

  return (
    <PortalShell
      sessionUser={user}
      initialProfile={initialProfile || undefined}
      initialSecurity={initialSecurity}
      initialSettings={initialSettings}
      identityConfig={identityConfig}
    />
  );
}
