import type { ReactNode } from 'react'
import { useOutletContext } from 'react-router'
import { Card } from '../ui/Card'
import { EmptyState } from '../ui/EmptyState'
import { Btn } from '../ui/Btn'

export type Role = 'Client' | 'Specialist' | 'Admin' | 'Finance' | 'OrgAdmin'
export type RoleContextType = { role: Role; setRole: (r: Role) => void }

const label = (r: Role) => (r === 'OrgAdmin' ? 'organization admin' : r.toLowerCase())

/**
 * Shows its children only to the given role (or any of several roles, for pages shared
 * between them: the finance pages are open to finance officers and platform admins).
 */
export function RoleOnly({ role: need, children }: { role: Role | Role[]; children: ReactNode }) {
  const { role, setRole } = useOutletContext<RoleContextType>()
  const allowed = Array.isArray(need) ? need : [need]
  if (allowed.includes(role)) return <>{children}</>
  const first = allowed[0]
  return (
    <Card>
      <EmptyState
        title={`This page is for the ${allowed.map(label).join(' or ')} view`}
        text={`You are looking at Rebound as ${role === 'Client' ? 'a client' : role === 'Specialist' ? 'a specialist' : role === 'Finance' ? 'a finance officer' : role === 'OrgAdmin' ? 'an organization admin' : 'an admin'}. Switch your account to see this page.`}
        action={<Btn onClick={() => setRole(first)}>Switch to {label(first)} view</Btn>}
      />
    </Card>
  )
}
