import { CircleCheck, Clock, Ban, UserX } from 'lucide-react'

// 'Missed' = the client did not attend. The session is not refunded.
export function StatusBadge({ status }: { status: 'Confirmed' | 'Completed' | 'Cancelled' | 'Missed' }) {
  const m = {
    Confirmed: [CircleCheck, 'bg-ok-tint text-ok'],
    Completed: [Clock, 'bg-sand text-ink'],
    Cancelled: [Ban, 'bg-bad-tint text-bad'],
    Missed: [UserX, 'bg-warn-tint text-warn'],
  } as const
  const [I, c] = m[status]
  return (
    <span className={`inline-flex items-center gap-1.5 rounded-full px-3 h-7 font-semibold text-[13px] ${c}`}>
      <I size={16} aria-hidden /> {status}
    </span>
  )
}
