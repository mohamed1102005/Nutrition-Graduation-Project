import { ArrowDown, ArrowUp, Minus } from 'lucide-react'
import { useLanguage } from '../../context/LanguageContext'

export function PainTrend({ c }: { c: any }) {
  const { t: tr } = useLanguage()
  const t = c.painTrend ?? { now: 0, delta: 0, dir: 'flat' }
  const I = t.dir === 'up' ? ArrowUp : t.dir === 'down' ? ArrowDown : Minus
  const cls = t.dir === 'up' ? 'text-bad' : t.dir === 'down' ? 'text-ok' : 'text-ink-2'
  const word = t.dir === 'up'
    ? tr('qas.pain_up', 'up {n}').replace('{n}', String(t.delta))
    : t.dir === 'down'
    ? tr('qas.pain_down', 'down {n}').replace('{n}', String(-t.delta))
    : tr('qas.pain_flat', 'no change')
  return (
    <span className="inline-flex items-center gap-1.5 whitespace-nowrap" title={tr('qas.pain_title', 'Pain {now} out of 10, {word} since last week').replace('{now}', String(t.now)).replace('{word}', word)}>
      <I size={16} className={cls} aria-hidden />
      <span className="num text-[18px]">{t.now}</span>
      <span className={`text-[13px] font-semibold ${cls}`}>{word}</span>
    </span>
  )
}
