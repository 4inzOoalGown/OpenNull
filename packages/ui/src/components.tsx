import { useEffect, useState, type ReactNode } from 'react';

export function Section({ title, hint, children }: { title?: string; hint?: string; children: ReactNode }) {
  return (
    <section className="section">
      {title && <h2>{title}</h2>}
      {hint && <p className="hint">{hint}</p>}
      {children}
    </section>
  );
}

export function Card({ children }: { children: ReactNode }) {
  return <div className="card">{children}</div>;
}

export function Setting({ label, desc, children }: { label: ReactNode; desc?: ReactNode; children?: ReactNode }) {
  return (
    <div className="setting">
      <div className="label">
        <div>{label}</div>
        {desc && <div className="desc">{desc}</div>}
      </div>
      {children}
    </div>
  );
}

export function ToggleSetting(props: { label: ReactNode; desc?: ReactNode; checked: boolean; disabled?: boolean; onChange: (value: boolean) => void }) {
  return (
    <label className="setting" style={{ cursor: props.disabled ? 'default' : 'pointer' }}>
      <div className="label">
        <div>{props.label}</div>
        {props.desc && <div className="desc">{props.desc}</div>}
      </div>
      <input type="checkbox" className="toggle" checked={props.checked} disabled={props.disabled} onChange={(e) => props.onChange(e.target.checked)} />
    </label>
  );
}

export function SelectSetting<T extends string>(props: { label: ReactNode; desc?: ReactNode; value: T; options: { value: T; label: string }[]; onChange: (value: T) => void }) {
  return (
    <Setting label={props.label} desc={props.desc}>
      <select className="select" value={props.value} onChange={(e) => props.onChange(e.target.value as T)}>
        {props.options.map((o) => (
          <option key={o.value} value={o.value}>
            {o.label}
          </option>
        ))}
      </select>
    </Setting>
  );
}

/** Text field that commits on blur / Enter instead of on every key stroke. */
export function TextSetting({ label, desc, value, placeholder, onCommit }: { label: string; desc?: string; value: string; placeholder?: string; onCommit: (value: string) => void }) {
  const [text, setText] = useState(value);
  useEffect(() => setText(value), [value]);
  return (
    <Setting label={label} desc={desc}>
      <input
        className="input"
        style={{ width: 320 }}
        value={text}
        placeholder={placeholder}
        spellCheck={false}
        onChange={(e) => setText(e.target.value)}
        onBlur={() => text !== value && onCommit(text.trim())}
        onKeyDown={(e) => e.key === 'Enter' && (e.target as HTMLInputElement).blur()}
      />
    </Setting>
  );
}
