import { useRef, type KeyboardEvent, type ReactNode } from "react";

export interface SegmentedItem<T extends string> {
  id: T;
  label: ReactNode;
  title?: string;
  badge?: boolean;
}

/**
 * Dohko UI · abas segmentadas (o controle de abas padrão da Dohko).
 * Acessível (role="tablist", setas do teclado) e sem atraso: a troca é só estado local.
 * Use junto com <KeepMounted> para que o conteúdo da aba não seja recriado a cada clique.
 */
export function Segmented<T extends string>({ items, value, onChange, label, className = "" }: {
  items: SegmentedItem<T>[];
  value: T;
  onChange: (id: T) => void;
  label: string;
  className?: string;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const onKey = (e: KeyboardEvent) => {
    if (e.key !== "ArrowRight" && e.key !== "ArrowLeft") return;
    e.preventDefault();
    const i = items.findIndex((x) => x.id === value);
    const next = items[(i + (e.key === "ArrowRight" ? 1 : items.length - 1)) % items.length];
    onChange(next.id);
    ref.current?.querySelector<HTMLButtonElement>(`[data-id="${next.id}"]`)?.focus();
  };
  return (
    <div ref={ref} className={`seg ${className}`} role="tablist" aria-label={label} onKeyDown={onKey}>
      {items.map((it) => (
        <button
          key={it.id}
          data-id={it.id}
          role="tab"
          type="button"
          aria-selected={it.id === value}
          tabIndex={it.id === value ? 0 : -1}
          className={it.id === value ? "on" : ""}
          title={it.title}
          onClick={() => onChange(it.id)}
        >
          {it.label}
          {it.badge && <span className="seg-dot" aria-label="novidade" />}
        </button>
      ))}
    </div>
  );
}
