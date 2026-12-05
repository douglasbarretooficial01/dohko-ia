import { useState, type ReactNode } from "react";

/**
 * Dohko UI · painel que continua montado depois de visto.
 * Só monta na primeira vez que fica ativo; depois apenas esconde (atributo hidden).
 * Resultado: voltar para a aba é instantâneo e o estado fica intacto (rolagem, formulários,
 * a prévia do app não recarrega, uma resposta em andamento continua chegando).
 */
export function KeepMounted({ active, children, className = "d-view" }: { active: boolean; children: ReactNode; className?: string }) {
  const [seen, setSeen] = useState(active);
  if (active && !seen) setSeen(true);
  if (!seen) return null;
  return (
    <div className={className} hidden={!active}>
      {children}
    </div>
  );
}
