import { useId } from 'react'

type EquipmentVisualProps = {
  kind?: string
  compact?: boolean
  className?: string
}

function Knob({ x, y, radius = 10 }: { x: number; y: number; radius?: number }) {
  return (
    <g>
      <circle cx={x} cy={y + 1.5} r={radius + 1} fill="#64748b" opacity=".15" />
      <circle cx={x} cy={y} r={radius} fill="#e2e8f0" stroke="#94a3b8" strokeWidth="1" />
      <circle cx={x} cy={y} r={radius - 3} fill="#f8fafc" stroke="#cbd5e1" strokeWidth=".6" />
      <path d={`M ${x} ${y - radius + 2} v 4`} stroke="#475569" strokeWidth="1.5" strokeLinecap="round" />
    </g>
  )
}

function Port({ x, y, color = '#475569' }: { x: number; y: number; color?: string }) {
  return (
    <g>
      <circle cx={x} cy={y} r="5.5" fill="#dbe1e7" stroke="#94a3b8" strokeWidth=".7" />
      <circle cx={x} cy={y} r="3.5" fill={color} />
      <circle cx={x} cy={y} r="1.3" fill="#0f172a" />
    </g>
  )
}

/** A decorative, locally rendered illustration of a serialized bench instrument. */
export function EquipmentVisual({ kind = 'oscilloscope', compact = false, className = '' }: EquipmentVisualProps) {
  const id = useId().replace(/:/g, '')
  const normalizedKind = kind.toLowerCase()
  const isPower = normalizedKind.includes('power') || normalizedKind.includes('supply')
  const isLogic = normalizedKind.includes('logic')
  const isGenerator = normalizedKind.includes('generator') || normalizedKind.includes('function')
  const isSpectrum = !isLogic && (normalizedKind.includes('spectrum') || normalizedKind.includes('analyzer'))
  const displayLabel = isPower ? 'DC POWER SUPPLY' : isLogic ? 'LOGIC ANALYZER' : isGenerator ? 'FUNCTION GENERATOR' : isSpectrum ? 'SPECTRUM ANALYZER' : 'DIGITAL OSCILLOSCOPE'

  return (
    <div
      aria-hidden="true"
      className={`relative flex items-center justify-center overflow-hidden rounded-xl bg-gradient-to-br from-slate-50 via-slate-100/80 to-emerald-50/70 ${compact ? 'min-h-24 px-2 py-1' : 'min-h-40 px-5 py-3'} ${className}`}
    >
      <svg viewBox="0 0 300 164" className={`w-full ${compact ? 'max-w-[200px]' : 'max-w-[270px]'}`} fill="none" aria-hidden="true" focusable="false">
        <defs>
          <linearGradient id={`${id}-body`} x1="150" y1="39" x2="150" y2="133" gradientUnits="userSpaceOnUse">
            <stop stopColor="#fff" />
            <stop offset="1" stopColor="#e8edf1" />
          </linearGradient>
          <linearGradient id={`${id}-side`} x1="260" y1="48" x2="273" y2="130" gradientUnits="userSpaceOnUse">
            <stop stopColor="#cbd5df" />
            <stop offset="1" stopColor="#94a3b8" />
          </linearGradient>
          <linearGradient id={`${id}-screen`} x1="55" y1="58" x2="168" y2="112" gradientUnits="userSpaceOnUse">
            <stop stopColor="#152c2b" />
            <stop offset="1" stopColor="#0e1c23" />
          </linearGradient>
        </defs>

        <ellipse cx="150" cy="144" rx="114" ry="7" fill="#64748b" opacity=".10" />
        <path d="M45 43 56 32h197l17 13-10 7H45Z" fill="#f8fafc" stroke="#d2dae2" />
        <path d="M260 45h10v83l-10 9Z" fill={`url(#${id}-side)`} stroke="#94a3b8" strokeWidth=".8" />
        <rect x="33" y="43" width="229" height="93" rx="8" fill={`url(#${id}-body)`} stroke="#b8c5d1" />
        <rect x="34" y="50" width="7" height="77" rx="2" fill="#cbd5e1" />
        <rect x="253" y="50" width="7" height="77" rx="2" fill="#cbd5e1" />
        <path d="M49 136h23v5H48Zm176 0h22l1 5h-23Z" fill="#64748b" />
        <text x="49" y="53" fill="#64748b" fontSize="4.1" letterSpacing=".75" fontFamily="Arial, sans-serif" fontWeight="700">{displayLabel}</text>
        <circle cx="243" cy="51" r="2" fill="#0b8062" />

        {isPower ? (
          <>
            <rect x="49" y="62" width="125" height="48" rx="4" fill="#334155" />
            <rect x="54" y="67" width="115" height="37" rx="2" fill="#d4e8d8" />
            <text x="61" y="83" fill="#1f5144" fontFamily="monospace" fontSize="14" letterSpacing="1">24.00 <tspan fontSize="7">V</tspan></text>
            <text x="61" y="98" fill="#1f5144" fontFamily="monospace" fontSize="13" letterSpacing="1">0.500 <tspan fontSize="7">A</tspan></text>
            <text x="153" y="78" fill="#457060" fontFamily="Arial, sans-serif" fontSize="4">CV</text>
            <Knob x={196} y={77} radius={12} />
            <Knob x={230} y={77} radius={12} />
            <text x="187" y="96" fill="#64748b" fontSize="4" fontFamily="Arial, sans-serif">VOLTAGE</text>
            <text x="221" y="96" fill="#64748b" fontSize="4" fontFamily="Arial, sans-serif">CURRENT</text>
            <Port x={195} y={113} color="#be4545" />
            <Port x={214} y={113} />
            <Port x={233} y={113} color="#188260" />
            <rect x="51" y="119" width="18" height="6" rx="2" fill="#d7dee5" stroke="#94a3b8" strokeWidth=".5" />
            <circle cx="76" cy="122" r="1.7" fill="#059669" />
          </>
        ) : (
          <>
            <rect x="49" y="61" width="127" height="60" rx="4" fill="#334155" stroke="#64748b" strokeWidth=".6" />
            <rect x="54" y="66" width="117" height="50" rx="2" fill={`url(#${id}-screen)`} />
            {[66, 84, 102, 120, 138, 156].map((x) => <path key={`x${x}`} d={`M${x} 69v43`} stroke="#6aa79a" opacity=".16" strokeWidth=".6" />)}
            {[75, 85, 95, 105].map((y) => <path key={`y${y}`} d={`M57 ${y}h111`} stroke="#6aa79a" opacity=".16" strokeWidth=".6" />)}
            {isLogic ? (
              <>
                <path d="M57 80h16v-9h18v9h24v-9h20v9h33M57 96h29v-9h22v9h32v-9h28" stroke="#6ee7b7" strokeWidth="1.7" strokeLinejoin="round" />
                <path d="M57 107h12v-6h16v6h27v-6h16v6h28v-6h12" stroke="#93c5fd" strokeWidth="1.2" />
              </>
            ) : isSpectrum ? (
              <path d="m57 105 9-1 6 2 7-3 6 1 7-4 5-10 6-19 6 25 5 6 9-3 7-13 5 16 8 2 8-1 7 3 8-2" stroke="#6ee7b7" strokeWidth="1.7" strokeLinejoin="round" />
            ) : (
              <>
                <path d="M57 91c9-24 17-24 26 0s17 24 26 0 17-24 26 0 17 24 26 0l7-13" stroke="#6ee7b7" strokeWidth="1.8" strokeLinecap="round" />
                {!isGenerator && <path d="M57 101h17V84h24v17h24V84h24v17h22" stroke="#f8d76d" opacity=".7" strokeWidth="1" />}
              </>
            )}
            <text x="59" y="73" fill="#a7f3d0" fontSize="3.8" fontFamily="monospace">{isGenerator ? '1.000 MHz' : isLogic ? 'CH 0–7 · RUN' : isSpectrum ? '100 MHz / DIV' : 'CH1  2.00 V'}</text>
            <text x="130" y="112" fill="#89b4ac" fontSize="3.5" fontFamily="monospace">{isLogic ? '1 GS/s' : 'T  500 μs'}</text>
            <rect x="183" y="63" width="62" height="9" rx="2" fill="#e2e8f0" />
            {[188, 199, 210, 221, 232].map((x) => <rect key={x} x={x} y="65" width="7" height="4" rx="1" fill="#b5c3cf" />)}
            <Knob x={199} y={88} radius={11} />
            <Knob x={230} y={88} radius={11} />
            <Knob x={190} y={111} radius={5} />
            <Knob x={206} y={111} radius={5} />
            <Knob x={222} y={111} radius={5} />
            <Knob x={238} y={111} radius={5} />
            <rect x="52" y="125" width="12" height="3" rx="1" fill="#94a3b8" />
            <circle cx="71" cy="126.5" r="1.5" fill="#059669" />
            {isLogic ? (
              <>
                <rect x="187" y="122" width="55" height="7" rx="1.5" fill="#334155" />
                {[191, 198, 205, 212, 219, 226, 233].map((x) => <rect key={x} x={x} y="124" width="3" height="3" fill="#94a3b8" />)}
              </>
            ) : (
              <><Port x={199} y={126} color="#cdb453" /><Port x={229} y={126} color="#467cbd" /></>
            )}
          </>
        )}
      </svg>
    </div>
  )
}
