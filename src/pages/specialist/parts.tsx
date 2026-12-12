/**
 * Backward compatibility re-export layer for specialist components.
 * Individual components now live in `src/components/specialist/`.
 */
export { PainTrend } from '../../components/specialist/PainTrend'
export { Flag } from '../../components/specialist/Flag'

type T = (key: string, fallback?: string) => string

const words = (v: string) => v.replace(/_/g, ' ').replace(/^./, (m) => m.toUpperCase())

/** A stored goal value (lose_fat) as a word in the current language. */
export const goalText = (t: T, g?: string | null) => (g ? t(`onboarding.goal_${g}`, words(g)) : '—')

/** A stored body area (lower_back) as a word in the current language. */
export const areaText = (t: T, a?: string | null) => (a ? t(`onboarding.area_${a}`, words(a)) : '')

/** "Today", "Yesterday", "3 days ago" or "Never" from a whole number of days (null = never). */
export const daysAgoText = (t: T, days?: number | null) => {
  if (days === null || days === undefined) return t('qas.never', 'Never')
  if (days <= 0) return t('qas.today', 'Today')
  if (days === 1) return t('qas.yesterday', 'Yesterday')
  return t('qas.days_ago', '{n} days ago').replace('{n}', String(days))
}
