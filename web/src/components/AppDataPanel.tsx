import { useCallback, useEffect, useState } from "react";
import { api, type AppData } from "../api";
import { Icon } from "../dohko/Icon";

interface Props {
  convId: string;
  published: boolean;
}

/** O que os usuários do app enviaram (formulários, pedidos, agendamentos…). Só o dono vê. */
export function AppDataPanel({ convId, published }: Props) {
  const [env, setEnv] = useState<"test" | "live">(published ? "live" : "test");
  const [collection, setCollection] = useState<string | undefined>();
  const [data, setData] = useState<AppData | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    setError("");
    try {
      setData(await api.appData(convId, env, collection));
    } catch {
      setError("Não foi possível carregar os dados.");
    }
  }, [convId, env, collection]);

  useEffect(() => {
    load();
    const t = setInterval(load, 10_000); // novos envios aparecem sozinhos
    return () => clearInterval(t);
  }, [load]);

  const remove = async (id: string) => {
    setBusy(true);
    try {
      await api.deleteRecord(convId, id);
      await load();
    } finally {
      setBusy(false);
    }
  };

  const clearTest = async () => {
    setBusy(true);
    try {
      await api.clearTestData(convId);
      setCollection(undefined);
      await load();
    } finally {
      setBusy(false);
    }
  };

  const cols: string[] = [];
  for (const r of data?.records ?? []) for (const k of Object.keys(r.data)) if (!cols.includes(k)) cols.push(k);
  const current = data?.collection ?? null;
  const fmt = (v: unknown) => (v === null || v === undefined ? "" : typeof v === "object" ? JSON.stringify(v) : String(v));

  return (
    <div className="appdata">
      <div className="appdata-head">
        <div className="seg">
          <button className={env === "test" ? "on" : ""} onClick={() => { setEnv("test"); setCollection(undefined); }}>Teste (prévia)</button>
          <button className={env === "live" ? "on" : ""} disabled={!published} title={published ? "" : "Publique o app para receber dados reais"} onClick={() => { setEnv("live"); setCollection(undefined); }}>
            Publicado
          </button>
        </div>
        <div className="spacer" />
        {current && (
          <a className="btn ghost sm" href={api.appDataCsvUrl(convId, env, current)} download>
            Baixar Excel (CSV)
          </a>
        )}
        {env === "test" && !!data?.collections.length && (
          <button className="btn ghost sm" disabled={busy} onClick={clearTest}>Limpar dados de teste</button>
        )}
      </div>

      {error && <div className="notice error">{error}</div>}

      {!data ? (
        <div className="muted center">Carregando…</div>
      ) : !data.collections.length ? (
        <div className="appdata-empty muted">
          <div className="preview-glyph"><Icon name="clipboard" size="xl" /></div>
          <strong>Nenhum dado {env === "test" ? "de teste" : "recebido"} ainda</strong>
          <p>
            Quando alguém preencher um formulário, fizer um pedido ou agendar pelo app, aparece aqui.
            {env === "test" ? " Experimente enviar algo na aba Prévia." : ""} Só você vê estes dados.
          </p>
          <p className="small">Seu app ainda não tem formulário? Peça no chat: “salve os pedidos para eu ver no painel”.</p>
        </div>
      ) : (
        <>
          <div className="appdata-cols">
            {data.collections.map((c) => (
              <button key={c.name} className={`chip ${c.name === current ? "on" : ""}`} onClick={() => setCollection(c.name)}>
                {c.name.startsWith("publico_") && <Icon name="globe" size="sm" label="Lista pública" />}{c.name.replace(/^publico_/, "").replace(/_/g, " ")} <span className="muted">{c.count}</span>
              </button>
            ))}
          </div>
          <div className="appdata-table">
            <table>
              <thead>
                <tr>
                  <th>Quando</th>
                  {cols.map((c) => <th key={c}>{c}</th>)}
                  <th />
                </tr>
              </thead>
              <tbody>
                {data.records.map((r) => (
                  <tr key={r.id}>
                    <td className="nowrap">{new Date(r.created_at).toLocaleString("pt-BR", { dateStyle: "short", timeStyle: "short" })}</td>
                    {cols.map((c) => <td key={c}>{fmt(r.data[c])}</td>)}
                    <td><button className="link small danger" disabled={busy} onClick={() => remove(r.id)}>Apagar</button></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {current?.startsWith("publico_") && <p className="muted small working"><Icon name="globe" size="sm" /> Lista pública: o app pode mostrar estes dados para qualquer visitante.</p>}
        </>
      )}
    </div>
  );
}
