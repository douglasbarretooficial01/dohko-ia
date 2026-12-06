# Kit Dohko UI (cópia)

Cópia fiel do kit oficial da Dohko UI (`dohko-ui.css`, `dohko-next.css`, `dohko-icons.svg`), vinda do dohko-kit.
**Não edite estes arquivos à mão**: quando o kit mudar, copie de novo os três arquivos.
O que é da Dohko IA fica em `web/src/styles.css` (mapeia as classes do app para os tokens do kit).

Ordem de carga (em `web/src/main.tsx`): `dohko-ui.css` → `styles.css` → `ui/ui.css` → `dohko-next.css`.
O sprite de ícones é importado pelo Vite (`?url`), então sai com hash no nome e nunca fica velho no cache.
