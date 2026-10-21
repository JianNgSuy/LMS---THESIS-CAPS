import { CircleCheck, Clock3, Truck } from 'lucide-react'

type AssetStatusBadgeProps = {
  status: 'Available' | 'In Use' | 'In Transit / Out for Calibration'
  className?: string
}

const statusAppearance = {
  Available: {
    icon: CircleCheck,
    className: 'asset-status-available',
  },
  'In Use': {
    icon: Clock3,
    className: 'asset-status-in-use',
  },
  'In Transit / Out for Calibration': {
    icon: Truck,
    className: 'asset-status-transit',
  },
}

export function AssetStatusBadge({ status, className = '' }: AssetStatusBadgeProps) {
  const appearance = statusAppearance[status]
  const Icon = appearance.icon

  return (
    <span className={`asset-status-badge ${appearance.className} ${className}`}>
      <Icon aria-hidden="true" className="size-3.5 shrink-0" strokeWidth={2} />
      <span>{status}</span>
    </span>
  )
}
