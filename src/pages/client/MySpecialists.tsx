// MySpecialists.tsx — Dedicated view for active care team specialists.
//
// Shows specialists actively assigned to this member (either via B2B organization
// assignment or B2C active care team). Nobody picks their own specialists: org admins assign
// them for members and the platform matches everyone else when they get a plan.

import { useEffect, useState } from 'react'
import { Link } from 'react-router'
import { Building2, CalendarDays, AlertCircle, ShieldAlert, ListChecks } from 'lucide-react'
import { Avatar, Btn, Card, EmptyState, PageHead, Tag } from '../../ui'
import { api, getStoredUser } from '../../api'
import { useLanguage } from '../../context/LanguageContext'
import { SupportModal } from '../../components/support/SupportModal'

function getInitials(name = '') {
  return name
    .replace(/^(Dr\.|Coach)\s+/i, '')
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((w) => w[0]?.toUpperCase())
    .join('')
}

function fieldToSvc(field: string): 'move' | 'eat' | 'recover' {
  const f = field.toLowerCase()
  if (f === 'move') return 'move'
  if (f === 'eat') return 'eat'
  return 'recover'
}

export default function MySpecialists() {
  const { t } = useLanguage()
  const user = getStoredUser()
  const isOrgMember = Boolean(user?.organization || user?.organizationId)

  const [loading, setLoading] = useState(true)
  const [specialists, setSpecialists] = useState<any[]>([])
  const [error, setError] = useState<string | null>(null)
  const [hasMembership, setHasMembership] = useState(true)
  const [reportTarget, setReportTarget] = useState<{ id: number; name: string } | null>(null)

  const loadData = () => {
    setLoading(true)
    setError(null)
    api
      .getMySpecialists()
      .then((res) => {
        setSpecialists(res.specialists || [])
        setHasMembership(res.hasMembership !== false)
      })
      .catch((err: any) => {
        console.error('Failed to load care team:', err)
        setError(t('my_specialists.load_error', 'We could not load your care team. Check your connection and try again.'))
      })
      .finally(() => setLoading(false))
  }

  useEffect(() => {
    loadData()
  }, [])

  return (
    <div>
      <PageHead
        title={t('my_specialists.title', 'My specialists')}
        sub={t('my_specialists.sub', 'Your personal care team supporting your training, nutrition, and recovery.')}
      />
      {!isOrgMember && specialists.length > 0 && (
        <p className="text-[14px] text-ink-2 -mt-4 mb-6">
          {t('my_specialists.matched_note', 'We matched these specialists to you. You can change one when you renew your plan, or report a problem and our team will review it.')}
        </p>
      )}

      {loading ? (
        <Card className="p-8 text-center">
          <p className="text-ink-2">{t('my_specialists.loading', 'Loading your care team...')}</p>
        </Card>
      ) : error ? (
        <Card className="p-6 text-center">
          <div className="flex flex-col items-center gap-3">
            <AlertCircle size={32} className="text-bad" />
            <p className="text-ink font-semibold">{error}</p>
            <Btn variant="secondary" onClick={loadData}>
              {t('my_specialists.retry', 'Try again')}
            </Btn>
          </div>
        </Card>
      ) : specialists.length === 0 ? (
        <Card className="p-4 sm:p-8">
          {isOrgMember ? (
            <EmptyState
              title={t('my_specialists.empty_title', 'No specialists assigned yet')}
              text={t('my_specialists.empty_org', 'Your organization assigns your specialists. They will appear here as soon as they are assigned.')}
            />
          ) : !hasMembership ? (
            <div className="max-w-xl mx-auto py-4">
              <EmptyState
                title={t('my_specialists.need_plan_title', 'Choose a plan to meet your care team')}
                text={t('my_specialists.need_plan_sub', 'Once you have a plan, we match you with specialists in Move, Eat and Recover.')}
                action={<Btn to="/app/bookings/checkout">{t('account.choose_plan', 'Choose a plan')}</Btn>}
              />
              <ol className="mt-6 space-y-3 text-[15px]" aria-label={t('my_specialists.steps_title', 'How it works')}>
                {[
                  t('my_specialists.step1', 'Choose a plan. It decides how many specialists are on your team.'),
                  t('my_specialists.step2', 'We suggest a specialist for each field. Keep them or pick someone else.'),
                  t('my_specialists.step3', 'Book your first session with any of them.'),
                ].map((text, i) => (
                  <li key={i} className="flex gap-3 items-start">
                    <span className="size-7 shrink-0 rounded-full bg-ink text-white grid place-items-center text-[13px] font-bold num">{i + 1}</span>
                    <span className="pt-0.5">{text}</span>
                  </li>
                ))}
              </ol>
            </div>
          ) : (
            <EmptyState
              title={t('my_specialists.matching_title', 'We are matching your care team')}
              text={t('my_specialists.matching_sub', 'This page updates as soon as a specialist is available for you. Check back soon.')}
            />
          )}
        </Card>
      ) : (
        <>
        {!hasMembership && !isOrgMember && (
          <Card className="p-5 mb-5 flex flex-col sm:flex-row sm:items-center justify-between gap-3 bg-sand/40">
            <p className="flex items-start gap-2 text-[15px] font-semibold">
              <ListChecks size={18} className="mt-0.5 shrink-0" aria-hidden />
              {t('my_specialists.renew_note', 'Your membership has ended. Renew to book sessions. You can keep these specialists or choose others.')}
            </p>
            <Btn to="/app/bookings/checkout" className="whitespace-nowrap">{t('my_specialists.renew', 'Renew membership')}</Btn>
          </Card>
        )}
        <div className="grid gap-4 md:grid-cols-2 lg:grid-cols-3">
          {specialists.map((sp) => {
            const svc = fieldToSvc(sp.field || sp.type)
            return (
              <Card key={sp.specialistId} className="p-6 flex flex-col justify-between">
                <div>
                  <div className="flex items-start justify-between gap-3">
                    <div className="flex items-center gap-3">
                      <Avatar initials={getInitials(sp.name)} svc={svc} />
                      <div>
                        <h3 className="font-bold text-[18px] text-ink">{sp.name}</h3>
                        <div className="flex flex-wrap items-center gap-2 mt-1">
                          <Tag svc={svc}>{t(`checkout.field_${fieldToSvc(sp.field || sp.type)}`, sp.field || sp.type)}</Tag>
                          {sp.orgName && (
                            <span className="inline-flex items-center gap-1 text-[11px] font-bold bg-sand px-2 py-0.5 rounded-full text-ink border border-line">
                              <Building2 size={11} className="text-move" /> {sp.orgName}
                            </span>
                          )}
                        </div>
                      </div>
                    </div>
                  </div>

                  {sp.bio && (
                    <p className="text-ink-2 text-[14px] mt-4 line-clamp-3 leading-relaxed">
                      {sp.bio}
                    </p>
                  )}
                </div>

                <div className="mt-6 pt-4 border-t border-line flex flex-wrap items-center justify-between gap-3">
                  <div className="flex flex-col items-start gap-1">
                    <Link
                      to={`/app/specialists/${sp.specialistId}`}
                      className="text-[14px] font-semibold underline underline-offset-4 text-ink hover:text-ink-2"
                    >
                      {t('my_specialists.view_profile', 'View profile')}
                    </Link>
                    <button
                      type="button"
                      onClick={() => setReportTarget({ id: sp.specialistId, name: sp.name })}
                      className="text-[13px] font-semibold text-ink-2 hover:text-bad inline-flex items-center gap-1.5 cursor-pointer whitespace-nowrap"
                    >
                      <ShieldAlert size={14} aria-hidden /> {t('support.report_specialist', 'Report a problem')}
                    </button>
                  </div>
                  <Btn
                    to={`/app/specialists/${sp.specialistId}/book`}
                    className="gap-2 text-[14px] whitespace-nowrap"
                  >
                    <CalendarDays size={16} /> {t('my_specialists.book', 'Book a session')}
                  </Btn>
                </div>
              </Card>
            )
          })}
        </div>
        </>
      )}

      <SupportModal
        open={reportTarget !== null}
        onClose={() => setReportTarget(null)}
        initialCategory="specialist_conduct"
        initialTargetUserId={reportTarget?.id ?? null}
        initialTargetName={reportTarget?.name ?? ''}
      />
    </div>
  )
}

