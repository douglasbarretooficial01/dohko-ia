import { useEffect, useMemo, useState } from "react";
import { api, ApiError, brl, fmt, type Me, type Plan } from "../api";
import { Icon } from "../dohko/Icon";

const ERRORS: Record<string, string> = {
  STRIPE_NAO_CONFIGURADO: "Os pagamentos ainda não foram configurados neste servidor (falta a chave do Stripe).",
  PLANO_SEM_RECARGA: "Recargas avulsas estão disponíveis para quem tem plano pago.",
  JA_TEM_ASSINATURA_TROQUE_O_PLANO: "Você já tem uma assinatura. Use “Trocar para este plano”.",
  SOMENTE_DONO: "Só o dono do workspace pode mudar o plano.",
};

export function PlansModal({ me, onClose, onError }: { me: Me; onClose: () => void; onError: (msg: string) => void }) {
  const [plans, setPlans] = useState<Plan[]>([]);
  const current = me.workspace.plan;
  const [interval, setInterval] = useState<"month" | "year">(current?.interval ?? "month");
  const [tierPro, setTierPro] = useState<number>(current?.tier === "pro" ? current.tierCredits : 100);
  const [tierBiz, setTierBiz] = useState<number>(current?.tier === "business" ? current.tierCredits : 100);
  const [busy, setBusy] = useState<string | null>(null);
  const [topup, setTopup] = useState(100);
  const isOwner = me.role === "owner";
  const subscribed = !!me.workspace.hasSubscription;

  useEffect(() => {
    api.plans().then(setPlans);
    const esc = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", esc);
    return () => window.removeEventListener("keydown", esc);
  }, [onClose]);

  const tiers = useMemo(() => [...new Set(plans.map((p) => p.tierCredits))].sort((a, b) => a - b), [plans]);
  const pick = (line: "pro" | "business", t: number) => {
    const selected = plans.find((p) => p.tier === line && p.tierCredits === t && p.interval === interval);
    const monthlyTwin = plans.find((p) => p.tier === line && p.tierCredits === t && p.interval === "month");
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
      onError(ERRORS[code] ?? (e instanceof ApiError ? e.code : "Não foi possível abrir o pagamento."));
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

        <div className="plans three">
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

          {(["pro", "business"] as const).map((line) => {
            const t = line === "pro" ? tierPro : tierBiz;
            const setT = line === "pro" ? setTierPro : setTierBiz;
            const { selected, perMonth, saving, isCurrent } = pick(line, t);
            return (
              <div key={line} className={`plan ${line === "pro" ? "featured" : "business"}`}>
                <h3>{line === "pro" ? "Pro" : "Business"}</h3>
                <label className="tier-select">
                  <span className="muted small">Créditos por mês</span>
                  <select value={t} onChange={(e) => setT(Number(e.target.value))}>
                    {tiers.map((x) => <option key={x} value={x}>{fmt(x, 0)} créditos</option>)}
                  </select>
                </label>
                {selected && (
                  <>
                    <div className="price">
                      {brl(perMonth)}
                      <span className="muted small">/mês</span>
                    </div>
                    <div className="muted small">
                      {interval === "year" ? <>Cobrado {brl(selected.priceBRL)} por ano · economia de {brl(saving)}</> : <>Cobrado mensalmente</>}
                    </div>
                    <div className="muted small">{brl(perMonth / selected.monthlyCredits)} por crédito · {fmt(selected.monthlyCredits, 0)} créditos todo mês</div>
                    <ul className="plan-feats">
                      {line === "pro" ? (
                        <>
                          <li><Icon name="check" size="sm" />Tudo do Grátis, mais os créditos do plano</li>
                          <li><Icon name="check" size="sm" />Créditos acumulam por 2 meses</li>
                          <li><Icon name="check" size="sm" />Recarga avulsa quando precisar</li>
                          <li><Icon name="check" size="sm" />Troque de degrau quando quiser</li>
                        </>
                      ) : (
                        <>
                          <li><Icon name="check" size="sm" />Tudo do Pro</li>
                          <li><Icon name="check" size="sm" />Privacidade reforçada: só provedores de IA que não guardam nem treinam com seus dados</li>
                          <li><Icon name="check" size="sm" />Login corporativo com Google Workspace ou Microsoft 365</li>
                          <li><Icon name="check" size="sm" />Limite de créditos por pessoa</li>
                          <li><Icon name="check" size="sm" />Histórico de auditoria da equipe</li>
                        </>
                      )}
                    </ul>
                    <button
                      className={`btn block ${line === "pro" ? "gold" : "primary"}`}
                      disabled={isCurrent || busy !== null || !isOwner}
                      onClick={() => go(selected.id, () => (subscribed ? api.changePlan(selected.id) : api.checkout(selected.id)))}
                    >
                      {isCurrent ? "Plano atual" : busy === selected.id ? "Abrindo…" : subscribed ? "Trocar para este plano" : "Assinar"}
                    </button>
                    {subscribed && !isCurrent && <span className="muted small">A diferença é cobrada de forma proporcional na hora.</span>}
                  </>
                )}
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
