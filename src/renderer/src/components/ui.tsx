import { useEffect, useRef, useState, type ReactNode } from 'react'
import { getState, useStore } from '../store'

export function Section({ title, children, right, defaultOpen = true }: { title: string; children: ReactNode; right?: ReactNode; defaultOpen?: boolean }) {
  const [open, setOpen] = useState(defaultOpen)
  return (
    <div className="section">
      <div className="section-h" onClick={() => setOpen(!open)}>
        <span className="caret">{open ? '▾' : '▸'}</span>
        <span>{title}</span>
        <span className="grow" />
        <span onClick={(e) => e.stopPropagation()}>{right}</span>
      </div>
      {open && <div className="section-b">{children}</div>}
    </div>
  )
}

export function Row({ label, children, hint }: { label: string; children: ReactNode; hint?: string }) {
  return (
    <label className="row" title={hint}>
      <span className="row-l">{label}</span>
      <span className="row-c">{children}</span>
    </label>
  )
}

/**
 * Deslizador + campo numérico. Durante el arrastre usa `live` (sin historial) y al soltar consolida en un paso de deshacer.
 */
export function Slider({ value, min, max, step = 0.01, onChange, format, kf }: {
  value: number; min: number; max: number; step?: number; onChange: (v: number) => void; format?: (v: number) => string; kf?: ReactNode
}) {
  const [txt, setTxt] = useState<string | null>(null)
  const dragging = useRef(false)
  return (
    <span className="slider">
      <input
        type="range"
        min={min}
        max={max}
        step={step}
        value={Number.isFinite(value) ? value : 0}
        onPointerDown={() => {
          dragging.current = true
          getState().beginGesture()
        }}
        onPointerUp={() => {
          dragging.current = false
          getState().endGesture()
        }}
        onChange={(e) => onChange(Number(e.target.value))}
      />
      <input
        className="num"
        value={txt ?? (format ? format(value) : String(Math.round(value * 1000) / 1000))}
        onFocus={(e) => {
          setTxt(String(Math.round(value * 1000) / 1000))
          e.target.select()
        }}
        onChange={(e) => setTxt(e.target.value)}
        onBlur={() => {
          if (txt !== null) {
            const v = Number(txt.replace(',', '.'))
            if (Number.isFinite(v)) {
              getState().beginGesture()
              onChange(v)
              getState().endGesture()
            }
          }
          setTxt(null)
        }}
        onKeyDown={(e) => {
          if (e.key === 'Enter') (e.target as HTMLInputElement).blur()
          e.stopPropagation()
        }}
      />
      {kf}
    </span>
  )
}

export function NumInput({ value, onChange, step = 0.1, min, max, width = 64 }: { value: number; onChange: (v: number) => void; step?: number; min?: number; max?: number; width?: number }) {
  const [txt, setTxt] = useState<string | null>(null)
  return (
    <input
      className="num"
      style={{ width }}
      value={txt ?? String(Math.round(value * 1000) / 1000)}
      onFocus={(e) => {
        setTxt(String(Math.round(value * 1000) / 1000))
        e.target.select()
      }}
      onChange={(e) => setTxt(e.target.value)}
      onBlur={() => {
        if (txt !== null) {
          let v = Number(txt.replace(',', '.'))
          if (Number.isFinite(v)) {
            if (min !== undefined) v = Math.max(min, v)
            if (max !== undefined) v = Math.min(max, v)
            onChange(v)
          }
        }
        setTxt(null)
      }}
      onKeyDown={(e) => {
        if (e.key === 'Enter') (e.target as HTMLInputElement).blur()
        if (e.key === 'ArrowUp') onChange(value + step)
        if (e.key === 'ArrowDown') onChange(value - step)
        e.stopPropagation()
      }}
    />
  )
}

export function Select<T extends string>({ value, options, onChange }: { value: T; options: { id: T; name: string }[]; onChange: (v: T) => void }) {
  return (
    <select value={value} onChange={(e) => onChange(e.target.value as T)}>
      {options.map((o) => (
        <option key={o.id} value={o.id}>
          {o.name}
        </option>
      ))}
    </select>
  )
}

export function Toggle({ value, onChange, label }: { value: boolean; onChange: (v: boolean) => void; label?: string }) {
  return (
    <span className={`toggle ${value ? 'on' : ''}`} onClick={() => onChange(!value)}>
      <span className="knob" />
      {label && <span className="toggle-l">{label}</span>}
    </span>
  )
}

export function Color({ value, onChange }: { value: string; onChange: (v: string) => void }) {
  return <input type="color" value={value} onChange={(e) => onChange(e.target.value.toUpperCase())} />
}

export function TextInput({ value, onChange, placeholder, area }: { value: string; onChange: (v: string) => void; placeholder?: string; area?: boolean }) {
  const [v, setV] = useState(value)
  useEffect(() => setV(value), [value])
  const props = {
    value: v,
    placeholder,
    onChange: (e: any) => setV(e.target.value),
    onBlur: () => v !== value && onChange(v),
    onKeyDown: (e: any) => {
      e.stopPropagation()
      if (e.key === 'Enter' && !area) (e.target as HTMLInputElement).blur()
    }
  }
  return area ? <textarea rows={3} {...props} /> : <input type="text" {...props} />
}

export function Btn({ children, onClick, kind, title, disabled, small }: { children: ReactNode; onClick?: () => void; kind?: 'primary' | 'danger' | 'ghost'; title?: string; disabled?: boolean; small?: boolean }) {
  return (
    <button className={`btn ${kind ?? ''} ${small ? 'small' : ''}`} onClick={onClick} title={title} disabled={disabled}>
      {children}
    </button>
  )
}

export function Progress({ value }: { value: number }) {
  return (
    <span className="progress">
      <span style={{ width: `${Math.round(Math.max(0, Math.min(1, value)) * 100)}%` }} />
    </span>
  )
}

export function useToast() {
  return useStore((s) => s.toast)
}
