import { useEffect, useState } from 'react'
import { Search, CircleCheck, Clock, Ban, UserPlus } from 'lucide-react'
import { Avatar, Btn, Card, Dialog, EmptyState, Field, Gate, inputCls, PageHead, Segment, StateSwitcher, TableSkeleton, type DemoState } from '../../ui'
import type { Svc } from '../../data'
import { api } from '../../api'
import { useLanguage } from '../../context/LanguageContext'

type Status = 'Active' | 'Pending' | 'Suspended'
type Role = 'Client' | 'Specialist' | 'Admin' | 'Finance' | 'Org Admin' | 'Org_admin'
// org = the organization a member or org specialist belongs to (null for individuals and platform staff)
type U = { id: number; name: string; email: string; role: Role; status: Status; joined: string; active: string; org: string | null }

// "Today", "Yesterday" or a short date for an ISO timestamp.
function relDay(iso?: string | null): string {
  if (!iso) return '-'
  const day = (d: Date) => new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Cairo' }).format(d)
  const then = new Date(iso)
  const today = day(new Date())
  if (day(then) === today) return 'Today'
  if (day(then) === day(new Date(Date.now() - 86400000))) return 'Yesterday'
  return then.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' })
}

const st = {
  Active: [CircleCheck, 'bg-ok-tint text-[#1d6b3d]'],
  Pending: [Clock, 'bg-warn-tint text-[#7a5200]'],
  Suspended: [Ban, 'bg-bad-tint text-[#a02a2a]'],
} as const
const svcOf: Record<string, Svc> = {
  Client: 'move',
  Specialist: 'recover',
  Admin: 'eat',
  Finance: 'eat',
  'Org Admin': 'move',
  Org_admin: 'move',
  OrgAdmin: 'move',
}

function StatusPill({ s, label }: { s: Status; label?: string }) {
  const [I, c] = st[s]
  return <span className={`inline-flex items-center gap-1.5 rounded-full px-3 h-8 font-bold text-[14px] ${c}`}><I size={16} aria-hidden /> {label ?? s}</span>
}

function cap(s?: string): string {
  if (!s) return ''
  return s.charAt(0).toUpperCase() + s.slice(1).toLowerCase()
}

function formatRole(role?: string): Role {
  if (!role) return 'Client'
  const lower = role.toLowerCase()
  if (lower === 'org_admin') return 'Org Admin'
  return cap(lower) as Role
}

export default function Users() {
  const { t, isRtl } = useLanguage()
  // Only real accounts are ever shown: no sample rows while loading or when the request fails.
  const [rows, setRows] = useState<U[]>([])
  const [q, setQ] = useState('')
  const [role, setRole] = useState('All')
  const [status, setStatus] = useState('All')
  const [state, setState] = useState<DemoState>('loading')
  const [target, setTarget] = useState<U | null>(null)
  const [msg, setMsg] = useState('')
  const [msgBad, setMsgBad] = useState(false)

  // Create User dialog state
  const [createOpen, setCreateOpen] = useState(false)
  const [newName, setNewName] = useState('')
  const [newEmail, setNewEmail] = useState('')
  const [newPassword, setNewPassword] = useState('')
  const [newRole, setNewRole] = useState<'client' | 'specialist' | 'admin' | 'finance'>('finance')
  // Only for a new specialist
  const [newType, setNewType] = useState<'trainer' | 'nutritionist' | 'physical_therapist'>('trainer')
  const [newCredentials, setNewCredentials] = useState('')
  const [newRate, setNewRate] = useState('')
  const [createError, setCreateError] = useState('')
  const [creating, setCreating] = useState(false)

  const loadUsers = () => {
    api.getAdminUsers({
      q: q || undefined,
      role: role !== 'All' ? role.toLowerCase().replace(' ', '_') : undefined,
      status: status !== 'All' ? status.toLowerCase() : undefined,
    })
      .then((data) => {
        const mapped: U[] = (data?.users ?? []).map((u: any) => ({
          id: u.id,
          name: u.name,
          email: u.email,
          role: formatRole(u.rawRole ?? u.role),
          status: cap(u.rawStatus ?? u.status) as Status,
          joined: relDay(u.joined),
          active: relDay(u.active),
          org: u.organizationName ?? null,
        }))
        setRows(mapped)
        setState('loaded')
      })
      .catch((err) => {
        console.error('Failed to load admin users:', err)
        setState('error')
      })
  }

  useEffect(() => {
    loadUsers()
  }, [q, role, status])

  const roleLabel = (r: Role) => {
    switch (r) {
      case 'Client': return t('nav.client', 'Client')
      case 'Specialist': return t('nav.specialist', 'Specialist')
      case 'Admin': return t('nav.admin', 'Admin')
      case 'Finance': return t('nav.finance', 'Finance')
      case 'Org Admin': return t('nav.org_admin', 'Org Admin')
      default: return r
    }
  }

  const statusLabel = (s: Status) => {
    switch (s) {
      case 'Active': return t('users.status_active', 'Active')
      case 'Pending': return t('users.status_pending', 'Pending')
      case 'Suspended': return t('users.status_suspended', 'Suspended')
      default: return s
    }
  }

  const handleCreateUser = async (e: React.FormEvent) => {
    e.preventDefault()
    setCreateError('')
    if (!newName.trim() || !newEmail.trim() || !newPassword.trim()) {
      setCreateError(t('users.fill_all_fields', 'Please fill out all fields.'))
      return
    }
    if (newRole === 'specialist' && (!newCredentials.trim() || !(Number(newRate) > 0))) {
      setCreateError(t('users.specialist_fields', 'A specialist needs credentials and a session rate above 0.'))
      return
    }
    setCreating(true)
    try {
      const res = await api.adminCreateUser({
        name: newName.trim(),
        email: newEmail.trim(),
        password: newPassword,
        role: newRole,
        ...(newRole === 'specialist' ? { type: newType, credentials: newCredentials.trim(), rateEgp: Number(newRate) } : {}),
      })
      setMsg(t('users.user_created_msg', 'Account created for {name} ({role}).').replace('{name}', res.user.name).replace('{role}', roleLabel(formatRole(res.user.role))))
      setCreateOpen(false)
      setNewName('')
      setNewEmail('')
      setNewPassword('')
      setNewRole('finance')
      setNewCredentials('')
      setNewRate('')
      setMsgBad(false)
      loadUsers()
    } catch (err: any) {
      setCreateError(err.message || t('wpe.create_user_failed', 'Failed to create user.'))
    } finally {
      setCreating(false)
    }
  }

  const list = rows
    .filter((u) => {
      if (role === 'All') return true
      if (role === 'Org Admin') return u.role === 'Org Admin' || (u.role as string) === 'Org_admin'
      return u.role === role
    })
    .filter((u) => (status === 'All' ? true : u.status === status))
    .filter((u) => `${u.name} ${u.email}`.toLowerCase().includes(q.trim().toLowerCase()))

  const handleStatusChange = async (targetUser: U) => {
    const nextStatusLower = targetUser.status === 'Suspended' ? 'active' : 'suspended'
    const nextStatusTitle: Status = targetUser.status === 'Suspended' ? 'Active' : 'Suspended'
    try {
      const res = await api.updateUserStatus(targetUser.id, nextStatusLower)
      setRows((prev) => prev.map((r) => (r.id === targetUser.id ? { ...r, status: nextStatusTitle } : r)))
      const cancelled = (res as any)?.cancelledSessions ?? 0
      setMsgBad(false)
      setMsg(
        t('users.user_status_msg', '{name} is now {status}.').replace('{name}', targetUser.name).replace('{status}', statusLabel(nextStatusTitle)) +
          (cancelled > 0 ? ` ${t('users.sessions_cancelled', '{n} upcoming session(s) were cancelled and refunded.').replace('{n}', String(cancelled))}` : '')
      )
    } catch (err: any) {
      // The server said no (for example: you cannot suspend yourself). Show that, do not pretend it worked.
      setMsgBad(true)
      setMsg(err?.message || t('users.status_failed', 'Could not change this account.'))
    } finally {
      setTarget(null)
    }
  }

  const act = (u: U) => (
    u.status === 'Pending' ? null : (
      <Btn variant="secondary" className="min-h-11 h-11 px-4" onClick={() => setTarget(u)}>
        {u.status === 'Suspended' ? t('users.reactivate', 'Reactivate') : t('users.suspend', 'Suspend')}
      </Btn>
    )
  )

  return (
    <div>
      <PageHead
        title={t('users.title', 'Users')}
        sub={t('wpe.users_sub', '{n} accounts').replace('{n}', String(rows.length))}
        action={
          <Btn onClick={() => setCreateOpen(true)} className="flex items-center gap-2">
            <UserPlus size={18} aria-hidden /> {t('users.add_user', 'Add user')}
          </Btn>
        }
      />
      {msg && <p role="status" className={`mb-4 rounded-xl font-semibold px-4 py-3 ${msgBad ? 'bg-bad-tint text-bad' : 'bg-sand'}`}>{msg}</p>}
      <div className="flex flex-wrap items-center gap-3 mb-4">
        <div className="relative flex-1 min-w-[220px] max-w-sm">
          <Search size={18} className={`absolute top-1/2 -translate-y-1/2 text-ink-2 ${isRtl ? 'right-4' : 'left-4'}`} aria-hidden />
          <input
            type="search"
            aria-label={t('users.search_placeholder', 'Search users')}
            placeholder={t('users.search_placeholder', 'Search by name or email')}
            className={`${inputCls} ${isRtl ? 'pr-11 pl-4' : 'pl-11 pr-4'}`}
            value={q}
            onChange={(e) => setQ(e.target.value)}
          />
        </div>
        {/* <StateSwitcher value={state} onChange={setState} /> */}
      </div>
      <div className="flex flex-wrap gap-x-6 gap-y-3 mb-5">
        <div>
          <p className="label text-ink-2 mb-1.5">{t('users.role', 'Role')}</p>
          <Segment
            label={t('users.role', 'Role')}
            options={[
              { val: 'All', label: t('users.filter_all', 'All') },
              { val: 'Client', label: t('nav.client', 'Client') },
              { val: 'Specialist', label: t('nav.specialist', 'Specialist') },
              { val: 'Admin', label: t('nav.admin', 'Admin') },
              { val: 'Finance', label: t('nav.finance', 'Finance') },
              { val: 'Org Admin', label: t('nav.org_admin', 'Org Admin') },
            ]}
            value={role}
            onChange={setRole}
          />
        </div>
        <div>
          <p className="label text-ink-2 mb-1.5">{t('users.status', 'Status')}</p>
          <Segment
            label={t('users.status', 'Status')}
            options={[
              { val: 'All', label: t('users.filter_all', 'All') },
              { val: 'Active', label: t('users.status_active', 'Active') },
              { val: 'Suspended', label: t('users.status_suspended', 'Suspended') },
            ]}
            value={status}
            onChange={setStatus}
          />
        </div>
      </div>

      <Gate
        state={state === 'loaded' && rows.length === 0 ? 'empty' : state}
        retry={() => { setState('loading'); loadUsers() }}
        skeleton={<TableSkeleton rows={7} />}
        empty={<Card><EmptyState title={t('users.empty_title', 'No users yet')} text={t('users.empty_desc', 'Accounts appear here as people sign up.')} /></Card>}
      >
        {list.length === 0 ? (
          <Card><EmptyState title={t('users.no_match_title', 'No users match')} text={t('users.no_match_desc', 'Try a different search, or clear the filters.')} action={<Btn variant="secondary" onClick={() => { setQ(''); setRole('All'); setStatus('All') }}>{t('users.clear_filters', 'Clear search and filters')}</Btn>} /></Card>
        ) : (
          <>
            <Card className="hidden md:block overflow-x-auto">
              <table className={`w-full min-w-[820px] ${isRtl ? 'text-right' : 'text-left'}`}>
                <caption className="sr-only">{t('users.title', 'Users')}</caption>
                <thead>
                  <tr className="text-[13px] text-ink-2 border-b border-line">
                    {[
                      t('users.col_user', 'User'),
                      t('users.col_role', 'Role'),
                      t('users.col_status', 'Status'),
                      t('users.col_joined', 'Joined'),
                      t('users.col_last_active', 'Last active'),
                      '',
                    ].map((h, i) => (
                      <th key={i} scope="col" className="px-5 py-3 font-semibold">
                        {h || <span className="sr-only">{t('wpe.th_action', 'Action')}</span>}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {list.map((u) => (
                    <tr key={u.id} className="border-b border-line last:border-0">
                      <td className="px-5 py-3"><div className="flex items-center gap-3"><Avatar initials={u.name.replace(/^(Dr\.|Coach) /, '').split(' ').map((x) => x[0]).slice(0, 2).join('')} svc={svcOf[u.role]} size={40} /><div><p className="font-bold leading-5">{u.name}</p><p className="text-[13px] text-ink-2">{u.email}</p></div></div></td>
                      <td className="px-5 py-3 text-[15px]">
                        {roleLabel(u.role)}
                        {u.org && <span className="block text-[12px] text-ink-2">{u.org}</span>}
                      </td>
                      <td className="px-5 py-3"><StatusPill s={u.status} label={statusLabel(u.status)} /></td>
                      <td className="px-5 py-3 text-[15px] whitespace-nowrap">{u.joined === 'Recently' ? t('users.recently', 'Recently') : u.joined}</td>
                      <td className="px-5 py-3 text-[15px] whitespace-nowrap">{u.active === 'Today' ? t('common.today', 'Today') : u.active === 'Yesterday' ? t('common.yesterday', 'Yesterday') : u.active}</td>
                      <td className="px-5 py-3 text-right">{act(u)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </Card>
            <ul className="md:hidden space-y-3">
              {list.map((u) => (
                <li key={u.id}>
                  <Card className="p-4">
                    <div className="flex items-center gap-3">
                      <Avatar initials={u.name.replace(/^(Dr\.|Coach) /, '').split(' ').map((x) => x[0]).slice(0, 2).join('')} svc={svcOf[u.role]} size={44} />
                      <div className="min-w-0"><p className="font-bold">{u.name}</p><p className="text-[13px] text-ink-2 truncate">{u.email}</p></div>
                    </div>
                    <div className="flex flex-wrap items-center gap-3 mt-3">
                      <span className="text-[14px] font-semibold">{roleLabel(u.role)}{u.org ? ` · ${u.org}` : ''}</span>
                      <StatusPill s={u.status} label={statusLabel(u.status)} />
                      <span className="text-[13px] text-ink-2">
                        {t('users.col_last_active', 'Last active')}: {u.active === 'Today' ? t('common.today', 'Today') : u.active === 'Yesterday' ? t('common.yesterday', 'Yesterday') : u.active}
                      </span>
                    </div>
                    {act(u) && <div className="mt-3">{act(u)}</div>}
                  </Card>
                </li>
              ))}
            </ul>
          </>
        )}
      </Gate>

      <Dialog
        open={!!target}
        onClose={() => setTarget(null)}
        title={target?.status === 'Suspended' ? t('users.dialog_reactivate_title', 'Reactivate this account?') : t('users.dialog_suspend_title', 'Suspend this account?')}
      >
        {target && (
          <>
            <p className="text-ink-2">
              {target.status === 'Suspended'
                ? t('users.reactivate_desc', '{name} will be able to log in and book again.').replace('{name}', target.name)
                : t('users.suspend_desc', '{name} will be logged out and cannot book sessions. Their plan and history are kept.').replace('{name}', target.name)}
            </p>
            <div className="flex flex-col-reverse sm:flex-row gap-3 mt-6 sm:justify-end">
              <Btn variant="secondary" onClick={() => setTarget(null)}>{t('common.cancel', 'Cancel')}</Btn>
              <Btn
                className={target.status === 'Suspended' ? '' : '!bg-[#a02a2a]'}
                onClick={() => handleStatusChange(target)}
              >
                {target.status === 'Suspended' ? t('users.reactivate', 'Reactivate') : t('users.suspend_confirm', 'Suspend account')}
              </Btn>
            </div>
          </>
        )}
      </Dialog>

      <Dialog open={createOpen} onClose={() => setCreateOpen(false)} title={t('users.create_user_title', 'Create User')}>
        <form onSubmit={handleCreateUser} className="space-y-4">
          {createError && (
            <p role="alert" className="text-[14px] text-bad bg-bad-tint p-3 rounded-xl font-medium">
              {createError}
            </p>
          )}
          <Field label={t('users.full_name', 'Full name')}>
            <input
              type="text"
              required
              value={newName}
              onChange={(e) => setNewName(e.target.value)}
              className={inputCls}
              placeholder={t('users.placeholder_name', 'e.g. Tamer Fahmy')}
            />
          </Field>
          <Field label={t('users.email_addr', 'Email address')}>
            <input
              type="email"
              required
              value={newEmail}
              onChange={(e) => setNewEmail(e.target.value)}
              className={inputCls}
              placeholder={t('users.placeholder_email', 'e.g. finance@rebound.eg')}
            />
          </Field>
          <Field label={t('users.password', 'Password')} helper={t('users.min_password', 'Minimum 8 characters')}>
            <input
              type="password"
              required
              minLength={8}
              value={newPassword}
              onChange={(e) => setNewPassword(e.target.value)}
              className={inputCls}
              placeholder="••••••••"
            />
          </Field>
          <Field label={t('users.role_label', 'Role')} helper={t('users.role_helper', 'Finance role can only be assigned by Admin')}>
            <select
              value={newRole}
              onChange={(e) => setNewRole(e.target.value as any)}
              className={inputCls}
            >
              <option value="finance">{t('users.role_opt_finance', 'Finance (Financial Dashboards & Reports)')}</option>
              <option value="client">{t('users.role_opt_client', 'Client (Patient / Athlete)')}</option>
              <option value="specialist">{t('users.role_opt_specialist', 'Specialist (Doctor / Dietitian / Coach)')}</option>
              <option value="admin">{t('users.role_opt_admin', 'Admin (Full System Access)')}</option>
            </select>
          </Field>
          {newRole === 'specialist' && (
            <>
              <Field label={t('users.specialist_type', 'Specialist type')}>
                <select value={newType} onChange={(e) => setNewType(e.target.value as any)} className={inputCls}>
                  <option value="trainer">{t('users.type_trainer', 'Personal trainer (Move)')}</option>
                  <option value="nutritionist">{t('users.type_nutritionist', 'Dietitian (Eat)')}</option>
                  <option value="physical_therapist">{t('users.type_pt', 'Physical therapist (Recover)')}</option>
                </select>
              </Field>
              <Field label={t('users.credentials', 'Credentials')}>
                <input type="text" value={newCredentials} onChange={(e) => setNewCredentials(e.target.value)} className={inputCls} />
              </Field>
              <Field label={t('users.session_rate', 'Session rate (EGP)')} helper={t('users.session_rate_help', 'Clients pay this per session. It must be above 0.')}>
                <input type="number" min={1} value={newRate} onChange={(e) => setNewRate(e.target.value)} className={inputCls} />
              </Field>
            </>
          )}
          <div className="flex flex-col-reverse sm:flex-row gap-3 pt-2 sm:justify-end">
            <Btn variant="secondary" type="button" onClick={() => setCreateOpen(false)}>
              {t('common.cancel', 'Cancel')}
            </Btn>
            <Btn type="submit" disabled={creating}>
              {creating ? t('users.creating_btn', 'Creating...') : t('users.create_account_btn', 'Create Account')}
            </Btn>
          </div>
        </form>
      </Dialog>
    </div>
  )
}
