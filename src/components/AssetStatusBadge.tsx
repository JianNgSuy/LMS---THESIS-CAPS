import { CircleCheck, Clock3, Truck } from 'lucide-react'

type AssetStatusBadgeProps = {
  status: 'Available' | 'In Use' | 'In Transit / Out for Calibration'
  className?: string
}

const statusAppearance = {
  Available: {
    icon: CircleCheck,
    className: 'border-emerald-200 bg-emerald-50 text-emerald-800',
  },
  'In Use': {
    icon: Clock3,
    className: 'border-amber-200 bg-amber-50 text-amber-800',
  },
  'In Transit / Out for Calibration': {
    icon: Truck,
    className: 'border-blue-200 bg-blue-50 text-blue-800',
  },
}

export function AssetStatusBadge({ status, className = '' }: AssetStatusBadgeProps) {
  const appearance = statusAppearance[status]
  const Icon = appearance.icon

  return (
    <span className={`inline-flex max-w-full items-center gap-1.5 rounded-full border px-2.5 py-1 text-[11px] font-semibold leading-4 ${appearance.className} ${className}`}>
      <Icon aria-hidden="true" className="size-3.5 shrink-0" strokeWidth={2} />
      <span>{status}</span>
    </span>
  )
}
