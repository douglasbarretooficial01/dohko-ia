# Kit Dohko UI (cópia)

Cópia fiel do kit oficial da Dohko UI (`dohko-ui.css`, `dohko-next.css`, `dohko-icons.svg`) e do tema padrão
(`dohko-tema.css`, do pacote `dohko-ui-padrao` de 06/12/2026).
**Não edite estes arquivos à mão**: quando o kit mudar, copie de novo os quatro arquivos.
O `dohko-tema.js` do pacote não é copiado: a paleta "Cores" dele foi portada para React em `web/src/ui/cores.ts` e
`web/src/ui/CoresButton.tsx` (mesmas cores, mesmas regras e mesmas chaves `dk-cor-menu`/`dk-cor-fundo` no navegador).
O que é da Dohko IA fica em `web/src/styles.css` (mapeia as classes do app para os tokens do kit).

Ordem de carga (em `web/src/main.tsx`): `dohko-ui.css` → `styles.css` → `ui/ui.css` → `dohko-next.css` → `dohko-tema.css`.
O sprite de ícones é importado pelo Vite (`?url`), então sai com hash no nome e nunca fica velho no cache.
