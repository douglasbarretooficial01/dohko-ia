import { useEffect, useState } from "react";
import { api, ApiError, brl, fmt, type Me, type Plan } from "../api";
import { Icon } from "../dohko/Icon";

const ERRORS: Record<string, string> = {
  STRIPE_NAO_CONFIGURADO: "Os pagamentos ainda não foram configurados neste servidor (falta a chave do Stripe).",
  PLANO_SEM_RECARGA: "Recargas avulsas estão disponíveis para quem tem plano pago.",
  JA_TEM_ASSINATURA_TROQUE_O_PLANO: "Você já tem uma assinatura. Use “Trocar para este plano”.",
  SOMENTE_DONO: "Só o dono do workspace pode mudar o plano.",
  JA_E_O_PLANO_ATUAL: "Este já é o seu plano atual.",
  SEM_ASSINATURA: "Você ainda não tem assinatura. Use “Assinar”.",
  PLANO_INEXISTENTE: "Este plano não está mais disponível. Escolha um dos planos da tela.",
  RECARGA_ENTRE_50_E_1000: "A recarga precisa ficar entre 50 e 1.000 créditos.",
};

type Line = "basic" | "pro" | "business" | "enterprise";
const BUSINESS_FEATS = [
  "Privacidade reforçada: só provedores de IA que não guardam nem treinam com seus dados",
  "Login corporativo com Google Workspace ou Microsoft 365",
  "Limite de créditos por pessoa",
  "Histórico de auditoria da equipe",
];
const LINES: { tier: Line; name: string; business: boolean; feats: string[] }[] = [
  { tier: "basic", name: "Basic", business: false, feats: ["Tudo do Grátis, mais os créditos do plano", "Créditos acumulam por 2 meses", "Recarga avulsa quando precisar"] },
  { tier: "pro", name: "Pro", business: false, feats: ["Tudo do Basic", "Crédito mais barato que no Basic", "Troque de plano quando quiser"] },
  { tier: "business", name: "Business", business: true, feats: ["Tudo do Pro, com crédito mais barato", ...BUSINESS_FEATS] },
  { tier: "enterprise", name: "Enterprise", business: true, feats: ["Tudo do Business", "O menor preço por crédito"] },
];

export function PlansModal({ me: initialMe, onClose, onError }: { me: Me; onClose: () => void; onError: (msg: string) => void }) {
  // O plano pode ter mudado depois que a tela carregou (o Stripe confirma a troca por webhook): busca de novo ao abrir.
  const [me, setMe] = useState<Me>(initialMe);
  const [plans, setPlans] = useState<Plan[]>([]);
  const current = me.workspace.plan;
  const [interval, setInterval] = useState<"month" | "year">(current?.interval ?? "month");
  const [busy, setBusy] = useState<string | null>(null);
  const [topup, setTopup] = useState(100);
  const isOwner = me.role === "owner";
  const subscribed = !!me.workspace.hasSubscription;

  useEffect(() => {
    api.plans().then(setPlans);
    api.me().then(setMe).catch(() => {});
    const esc = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", esc);
    return () => window.removeEventListener("keydown", esc);
  }, [onClose]);

  const pick = (tier: Line) => {
    const selected = plans.find((p) => p.tier === tier && p.interval === interval);
    const monthlyTwin = plans.find((p) => p.tier === tier && p.interval === "month");
    const perMonth = selected ? (interval === "year" ? selected.priceBRL / 12 : selected.priceBRL) : 0;
    const saving = selected && monthlyTwin && interval === "year" ? monthlyTwin.priceBRL * 12 - selected.priceBRL : 0;
    return { selected, perMonth, saving, isCurrent: selected?.id === me.workspace.planId };
  };

  const go = async (key: string, fn: () => Promise<{ url?: string } | unknown>) => {
    setBusy(key);
    try {
      const r = (await fn()) as { url?: string };
      if (r?.url) location.href = r.url;
      else {
        onError("Plano trocado! Os créditos do novo plano entram assim que o pagamento for confirmado.");
        onClose();
      }
    } catch (e) {
      const code = e instanceof ApiError ? e.code.split(":")[0] : "";
      onError(ERRORS[code] ?? "Não foi possível concluir agora. Tente de novo em instantes.");
      setBusy(null);
    }
  };

  return (
    <div className="modal-bg" onClick={onClose}>
      <div className="modal plans-modal" onClick={(e) => e.stopPropagation()}>
        <button className="modal-x" onClick={onClose} aria-label="Fechar" title="Fechar"><Icon name="x" size="md" /></button>
        <h2>Planos Dohko IA</h2>
        <p className="muted">Preço em reais, cancele quando quiser. Todos os planos mantêm os créditos grátis diários.</p>
        {!isOwner && (
          <div className="notice credits" style={{ margin: "14px 0 0" }}>
            <span>Só o dono do workspace pode assinar planos ou comprar créditos. Os créditos são compartilhados pela equipe.</span>
          </div>
        )}

        <div className="interval-toggle">
          <div className="seg">
            <button className={interval === "month" ? "on" : ""} onClick={() => setInterval("month")}>Mensal</button>
            <button className={interval === "year" ? "on" : ""} onClick={() => setInterval("year")}>
              Anual <span className="tag gold">2 meses grátis</span>
            </button>
          </div>
        </div>

        <div className="plans five">
          <div className="plan">
            <h3>Grátis</h3>
            <div className="price">R$ 0<span className="muted small">/mês</span></div>
            <ul className="plan-feats">
              <li><Icon name="check" size="sm" />5 créditos por dia para criar apps</li>
              <li><Icon name="check" size="sm" />3 créditos por dia para o chat</li>
              <li><Icon name="check" size="sm" />Todos os modelos e o Dohko One</li>
              <li><Icon name="check" size="sm" />Especialistas e equipe</li>
            </ul>
            <button className="btn ghost block" disabled>{me.workspace.planId === "free" ? "Plano atual" : "Incluído"}</button>
          </div>

          {LINES.map((line) => {
            const { selected, perMonth, saving, isCurrent } = pick(line.tier);
            if (!selected) return null;
            return (
              <div key={line.tier} className={`plan ${line.tier === "pro" ? "featured" : line.business ? "business" : ""}`}>
                <h3>{line.name}</h3>
                <div className="price">
                  {brl(perMonth)}
                  <span className="muted small">/mês</span>
                </div>
                <div className="muted small">
                  {interval === "year" ? <>Cobrado {brl(selected.priceBRL)} por ano · economia de {brl(saving)}</> : <>Cobrado mensalmente</>}
                </div>
                <div className="muted small">{fmt(selected.monthlyCredits, 0)} créditos todo mês · {brl(perMonth / selected.monthlyCredits)} por crédito</div>
                <ul className="plan-feats">
                  {line.feats.map((f) => <li key={f}><Icon name="check" size="sm" />{f}</li>)}
                </ul>
                <button
                  className={`btn block ${line.tier === "pro" ? "gold" : "primary"}`}
                  disabled={isCurrent || busy !== null || !isOwner}
                  onClick={() => go(selected.id, () => (subscribed ? api.changePlan(selected.id) : api.checkout(selected.id)))}
                >
                  {isCurrent ? "Plano atual" : busy === selected.id ? "Abrindo…" : subscribed ? "Trocar para este plano" : "Assinar"}
                </button>
                {subscribed && !isCurrent && <span className="muted small">A diferença é cobrada de forma proporcional na hora.</span>}
              </div>
            );
          })}
        </div>

        {me.workspace.planId !== "free" && isOwner && current?.topupPriceBRL && (
          <div className="topup">
            <strong>Recarga avulsa</strong>
            <input type="range" min={50} max={1000} step={50} value={topup} onChange={(e) => setTopup(Number(e.target.value))} />
            <span>
              {topup} créditos · {brl(topup * current.topupPriceBRL)}
            </span>
            <button className="btn primary sm" disabled={busy !== null} onClick={() => go("topup", () => api.topup(topup))}>
              {busy === "topup" ? "Abrindo…" : "Comprar"}
            </button>
          </div>
        )}
        {subscribed && isOwner && (
          <button className="link small" disabled={busy !== null} onClick={() => go("portal", () => api.portal())}>
            Gerenciar assinatura (cartão, faturas e cancelamento)
          </button>
        )}
      </div>
    </div>
  );
}
