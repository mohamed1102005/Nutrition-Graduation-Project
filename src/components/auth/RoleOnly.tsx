import { useState, type ReactNode } from 'react'
import { useOutletContext } from 'react-router'
import { Card } from '../ui/Card'
import { EmptyState } from '../ui/EmptyState'
import { Btn } from '../ui/Btn'
import { IS_DEMO_MODE } from '../../api'
import { useLanguage } from '../../context/LanguageContext'

export type Role = 'Client' | 'Specialist' | 'Admin' | 'Finance' | 'OrgAdmin'
export type RoleContextType = {
  role: Role
  /** Demo builds only: really log in as another demo account. Resolves to an error message, or null on success. */
  switchRole?: (r: Role) => Promise<string | null>
}

/** The role comes from the signed-in user and nowhere else. */
export const roleFromUser = (u: { role?: string } | null | undefined): Role => {
  if (u?.role === 'org_admin') return 'OrgAdmin'
  if (u?.role === 'admin') return 'Admin'
  if (u?.role === 'finance') return 'Finance'
  if (u?.role === 'specialist') return 'Specialist'
  return 'Client'
}

/** Where each role lands after login and from the logo. */
export const homeFor = (r: Role) => {
  if (r === 'OrgAdmin') return '/app/org'
  if (r === 'Admin') return '/app/overview'
  if (r === 'Finance') return '/app/finance/overview'
  return '/app/today'
}

const ROLE_KEY: Record<Role, string> = {
  Client: 'auth.role_client',
  Specialist: 'auth.role_specialist',
  Admin: 'auth.role_admin',
  Finance: 'auth.role_finance',
  OrgAdmin: 'auth.role_org_admin',
}
const ROLE_FALLBACK: Record<Role, string> = {
  Client: 'client',
  Specialist: 'specialist',
  Admin: 'admin',
  Finance: 'finance',
  OrgAdmin: 'organization admin',
}

/**
 * Shows its children only to the given role (or any of several roles, for pages shared
 * between them: the finance pages are open to finance officers and platform admins).
 * Anyone else gets a "not available for your account" state. Only demo builds offer a
 * button that signs in as the right demo account; it never pretends to be another role.
 */
export function RoleOnly({ role: need, children }: { role: Role | Role[]; children: ReactNode }) {
  const { role, switchRole } = useOutletContext<RoleContextType>()
  const { t } = useLanguage()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const allowed = Array.isArray(need) ? need : [need]
  if (allowed.includes(role)) return <>{children}</>
  const first = allowed[0]
  const firstName = t(ROLE_KEY[first], ROLE_FALLBACK[first])
  const canSwitch = IS_DEMO_MODE && !!switchRole

  const doSwitch = async () => {
    if (!switchRole) return
    setBusy(true)
    setError('')
    const failure = await switchRole(first)
    // On success the app navigates to the new account's home, which unmounts this state.
    if (failure) {
      setError(failure)
      setBusy(false)
    }
  }

  return (
    <Card>
      <EmptyState
        title={t('auth.not_available_title', 'This page is not available for your account')}
        text={t('auth.not_available_text', 'It belongs to a different type of account. Go back to your own home page to continue.')}
        action={
          <div className="flex flex-col items-center gap-3">
            <div className="flex flex-wrap justify-center gap-3">
              <Btn to={homeFor(role)}>{t('auth.go_home', 'Go to my home page')}</Btn>
              {canSwitch && (
                <Btn variant="secondary" onClick={doSwitch} disabled={busy}>
                  {busy ? t('auth.switching', 'Switching...') : t('auth.switch_to', 'Switch to the {role} demo account').replace('{role}', firstName)}
                </Btn>
              )}
            </div>
            {error && <p role="alert" className="text-[14px] text-bad font-semibold">{error}</p>}
          </div>
        }
      />
    </Card>
  )
}
