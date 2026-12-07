import { type CSSProperties, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Icon } from "../dohko/Icon";
import { CORES_FUNDO, CORES_MENU, applyCores, type CorKey, readCores, saveCor } from "./cores";

const WIDTH = 316;

/** Botão "Cores" do rodapé do menu + a paleta do padrão Dohko UI (classes .dk-paleta de dohko-tema.css). */
export function CoresButton() {
  const [open, setOpen] = useState(false);
  const [cores, setCores] = useState(readCores);
  const [pos, setPos] = useState<{ left: number; bottom: number }>({ left: 12, bottom: 12 });
  const btn = useRef<HTMLButtonElement>(null);
  const pop = useRef<HTMLDivElement>(null);

  const pick = (k: CorKey, v: string | null) => {
    saveCor(k, v);
    setCores(applyCores());
  };

  useEffect(() => {
    if (!open) return;
    const close = (e: Event) => {
      if (pop.current?.contains(e.target as Node) || btn.current?.contains(e.target as Node)) return;
      setOpen(false);
    };
    const key = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      setOpen(false);
      btn.current?.focus();
    };
    const resize = () => setOpen(false);
    document.addEventListener("click", close);
    document.addEventListener("keydown", key);
    window.addEventListener("resize", resize);
    return () => {
      document.removeEventListener("click", close);
      document.removeEventListener("keydown", key);
      window.removeEventListener("resize", resize);
    };
  }, [open]);

  const toggle = () => {
    if (!open && btn.current) {
      const r = btn.current.getBoundingClientRect();
      // ao lado do menu; no celular (menu ocupa a tela) fica dentro da janela
      const left = Math.max(12, Math.min(r.right + 10, window.innerWidth - WIDTH - 12));
      setPos({ left, bottom: Math.max(12, window.innerHeight - r.bottom) });
    }
    setOpen(!open);
  };

  const group = (titulo: string, k: CorKey, lista: [string, string][], atual: string) => (
    <div className="dk-paleta-g">
      <b>{titulo}</b>
      <div className="dk-paleta-cores" role="radiogroup" aria-label={titulo}>
        {lista.map(([nome, cor]) => (
          <button
            key={cor}
            type="button"
            className="dk-cor"
            role="radio"
            aria-checked={atual === cor}
            aria-label={nome}
            title={nome}
            style={{ "--dk-cor": cor } as CSSProperties}
            onClick={() => pick(k, cor)}
          />
        ))}
        <label className="dk-cor dk-cor-outra" title="Outra cor" aria-checked={!lista.some(([, c]) => c === atual)}>
          <input
            type="color"
            className="dk-cor-livre"
            aria-label={`Escolher outra cor para ${titulo.toLowerCase()}`}
            value={atual.toLowerCase()}
            onChange={(e) => pick(k, e.target.value)}
          />
          <Icon name="plus" />
        </label>
      </div>
    </div>
  );

  return (
    <>
      <button
        ref={btn}
        className="link small"
        onClick={toggle}
        title="Cores"
        aria-label="Cores"
        aria-haspopup="dialog"
        aria-expanded={open}
      >
        <Icon name="sun" />
      </button>
      {open && createPortal(
        <div ref={pop} className="dk-paleta" role="dialog" aria-label="Cores do painel" style={{ left: pos.left, bottom: pos.bottom }}>
          <div className="dk-paleta-topo">
            <b>Cores do painel</b>
            <button type="button" className="dk-paleta-x" aria-label="Fechar" onClick={() => setOpen(false)}><Icon name="x" /></button>
          </div>
          {group("Menu", "dk-cor-menu", CORES_MENU, cores.menu)}
          {group("Fundo", "dk-cor-fundo", CORES_FUNDO, cores.fundo)}
          <button
            type="button"
            className="btn gold block dk-paleta-padrao"
            onClick={() => {
              saveCor("dk-cor-menu", null);
              pick("dk-cor-fundo", null);
            }}
          >
            Voltar ao padrão
          </button>
          <p className="dk-paleta-nota">O "+" abre qualquer cor. Fica salvo só neste navegador.</p>
        </div>,
        document.body,
      )}
    </>
  );
}
