import { useLanguage } from '../../context/LanguageContext'
import { CircleAlert, CircleCheck, TriangleAlert } from 'lucide-react'

export function PainChip({ n }: { n: number }) {
  const { t } = useLanguage()
  const c =
    n <= 3
      ? ['bg-ok-tint text-ok', CircleCheck, t('onboarding.pain_mild', 'Mild')]
      : n <= 6
      ? ['bg-warn-tint text-warn', TriangleAlert, t('onboarding.pain_moderate', 'Moderate')]
      : ['bg-bad-tint text-bad', CircleAlert, t('onboarding.pain_severe', 'Severe')]
  const I = c[1] as typeof CircleCheck
  return (
    <span className={`inline-flex items-center gap-1.5 rounded-full px-3 h-8 font-semibold text-[14px] whitespace-nowrap ${c[0]}`}>
      <I size={16} aria-hidden />
      <span className="num">{n}</span>/10 · {c[2] as string}
    </span>
  )
}
