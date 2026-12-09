/**
 * Envio do código de um app para um repositório do GitHub (API de conteúdo).
 * O token é usado só neste pedido: nunca é salvo, registrado em log nem enviado à auditoria.
 */

export const GITHUB_API = "https://api.github.com";

const err = (statusCode: number, message: string) => Object.assign(new Error(message), { statusCode });

export interface GithubPush {
  token: string;
  repo: string; // dono/nome
  branch: string;
  path: string;
  content: string;
  message: string;
}

export async function pushToGithub(fetchImpl: typeof fetch, p: GithubPush): Promise<{ commitUrl: string | null }> {
  const url = `${GITHUB_API}/repos/${p.repo}/contents/${p.path.split("/").map(encodeURIComponent).join("/")}`;
  const headers = {
    authorization: `Bearer ${p.token}`,
    accept: "application/vnd.github+json",
    "x-github-api-version": "2022-11-28",
    "user-agent": "dohko-ia",
  };
  const fail = (status: number) => {
    if (status === 401) return err(400, "GITHUB_TOKEN_INVALIDO");
    if (status === 403) return err(400, "GITHUB_SEM_PERMISSAO");
    if (status === 404) return err(400, "GITHUB_REPOSITORIO_NAO_ENCONTRADO");
    if (status === 409 || status === 422) return err(409, "GITHUB_CONFLITO");
    return err(502, "GITHUB_INDISPONIVEL");
  };
  let current: Response;
  try {
    current = await fetchImpl(`${url}?ref=${encodeURIComponent(p.branch)}`, { headers });
  } catch {
    throw err(502, "GITHUB_INDISPONIVEL");
  }
  let sha: string | undefined;
  if (current.ok) sha = ((await current.json().catch(() => ({}))) as { sha?: string }).sha;
  else if (current.status !== 404) throw fail(current.status);
  let put: Response;
  try {
    put = await fetchImpl(url, {
      method: "PUT",
      headers: { ...headers, "content-type": "application/json" },
      body: JSON.stringify({ message: p.message, content: Buffer.from(p.content, "utf8").toString("base64"), branch: p.branch, ...(sha ? { sha } : {}) }),
    });
  } catch {
    throw err(502, "GITHUB_INDISPONIVEL");
  }
  if (!put.ok) throw fail(put.status);
  const body = (await put.json().catch(() => ({}))) as { commit?: { html_url?: string } };
  return { commitUrl: body.commit?.html_url ?? null };
}
