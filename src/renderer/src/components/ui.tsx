import { useEffect, useId, useRef, useState, type ReactNode } from 'react'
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
  const id = useId()
  const dragging = useRef(false)
  const done = () => {
    if (!dragging.current) return
    dragging.current = false
    getState().endGesture()
  }
  // si el panel se cierra a mitad de arrastre, el gesto no puede quedarse abierto
  useEffect(() => done, [])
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
        onPointerUp={(e) => {
          done()
          e.currentTarget.blur() // devuelve el teclado a los atajos (Espacio, S...)
        }}
        onLostPointerCapture={done}
        onPointerCancel={done}
        onChange={(e) => {
          const v = Number(e.target.value)
          if (dragging.current) onChange(v)
          else getState().merging(id, () => onChange(v)) // con las flechas del teclado
        }}
      />
      <NumField value={value} min={min} max={max} step={step} onChange={onChange} format={format} />
      {kf}
    </span>
  )
}

const tidy = (v: number) => String(Math.round(v * 1000) / 1000)

/** Campo numérico: solo cambia el valor si se escribe otro; flechas arriba/abajo suben y bajan un paso. */
function NumField({ value, onChange, step, min, max, width, format }: { value: number; onChange: (v: number) => void; step: number; min?: number; max?: number; width?: number; format?: (v: number) => string }) {
  const id = useId()
  const [txt, setTxt] = useState<string | null>(null)
  const orig = useRef('')
  const clamp = (v: number) => Math.max(min ?? -Infinity, Math.min(max ?? Infinity, v))
  const parse = () => (txt === null || !txt.trim() ? NaN : Number(txt.replace(',', '.').replace(/[^\d.eE+-]/g, '')))
  return (
    <input
      className="num"
      style={width ? { width } : undefined}
      value={txt ?? (format ? format(value) : tidy(value))}
      onFocus={(e) => {
        orig.current = tidy(value)
        setTxt(orig.current)
        e.target.select()
      }}
      onChange={(e) => setTxt(e.target.value)}
      onBlur={() => {
        const v = parse()
        if (txt !== orig.current && Number.isFinite(v)) onChange(clamp(v))
        setTxt(null)
      }}
      onKeyDown={(e) => {
        e.stopPropagation()
        if (e.key === 'Enter') e.currentTarget.blur()
        if (e.key !== 'ArrowUp' && e.key !== 'ArrowDown') return
        e.preventDefault()
        const from = parse()
        const v = clamp(Math.round(((Number.isFinite(from) ? from : value) + (e.key === 'ArrowUp' ? step : -step)) * 1e6) / 1e6)
        orig.current = tidy(v)
        setTxt(orig.current)
        getState().merging(id, () => onChange(v))
      }}
    />
  )
}

export function NumInput({ value, onChange, step = 0.1, min, max, width = 64 }: { value: number; onChange: (v: number) => void; step?: number; min?: number; max?: number; width?: number }) {
  return <NumField value={value} onChange={onChange} step={step} min={min} max={max} width={width} />
}

export function Select<T extends string>({ value, options, onChange }: { value: T; options: { id: T; name: string }[]; onChange: (v: T) => void }) {
  return (
    <select value={value} onChange={(e) => { onChange(e.target.value as T); e.target.blur() }}>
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
  const id = useId()
  return <input type="color" value={value} onChange={(e) => getState().merging(id, () => onChange(e.target.value.toUpperCase()))} />
}

/** Texto en vivo: cada pulsación se aplica (se ve en la preview) y una ráfaga seguida es un solo paso de deshacer. */
export function TextInput({ value, onChange, placeholder, area }: { value: string; onChange: (v: string) => void; placeholder?: string; area?: boolean }) {
  const id = useId()
  const props = {
    value,
    placeholder,
    onChange: (e: any) => getState().merging(id, () => onChange(e.target.value)),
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
