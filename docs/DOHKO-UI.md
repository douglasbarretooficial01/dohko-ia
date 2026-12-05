# Dohko UI: layout padrão da interface

Camada leve de layout e navegação da Dohko IA, sem biblioteca externa (React puro + CSS).
Fica em `web/src/ui/`. A marca (laranja `#e8702a`, fundo creme `#fffbf8`, logo da Dohko Technology)
continua nos tokens de `:root` em `web/src/styles.css`.

## Princípios

1. **Clique instantâneo.** Trocar de aba ou de tela nunca recarrega a página nem refaz trabalho que já foi feito.
2. **Endereço para cada tela.** `/` (início), `/c/<id>` (conversa ou app), `/painel`. Voltar/avançar e F5 funcionam;
   Ctrl/Cmd+clique abre em outra aba.
3. **Leve.** Telas pouco usadas saem do pacote inicial e são baixadas com o navegador ocioso.
   Animações de no máximo 160 ms, só `opacity`/`transform`, desligadas com "reduzir movimento".

## Peças

| Arquivo | Para que serve |
|---|---|
| `ui/router.ts` | Roteador mínimo (History API): `usePathname`, `parseRoute`, `navigate`, `routePath`, `isPlainClick` |
| `ui/KeepMounted.tsx` | Painel que monta na primeira visita e depois só esconde (`hidden`): volta instantânea com o estado intacto |
| `ui/Segmented.tsx` | Abas segmentadas padrão (`role="tablist"`, setas do teclado, ponto de novidade) |
| `ui/lazy.ts` | `lazyWithPreload` (pedaço sob demanda com `preload()`) e `whenIdle`. Se uma publicação nova apagou os pedaços antigos, recarrega a página uma vez |
| `ui/prefetch.ts` | Pré-carrega a conversa ao passar o mouse ou focar o item da barra lateral (vale 30 s, usado uma vez) |
| `ui/ui.css` | `.d-view` (tela), `.d-loading` (barra fina), `.d-skeleton`, foco visível, abas chat/prévia no celular |

## Como a navegação funciona

- As **últimas 4 conversas abertas** ficam montadas e escondidas (`KEEP_ALIVE` em `App.tsx`). Voltar para uma delas
  é só mostrar: a rolagem, o texto digitado e a prévia do app continuam iguais, e uma resposta em andamento
  continua chegando (antes, trocar de conversa cancelava a resposta).
- A 5ª conversa desmonta a mais antiga. Reabrir busca de novo no servidor (nunca mostra dado velho).
- Na prévia do construtor, o iframe do app continua montado nas abas Dados e Código: voltar para Prévia
  não recarrega o app. A aba Dados só consulta o servidor quando está visível e a conversa está na frente.
- No celular, chat e prévia do construtor viram duas abas; um ponto laranja avisa quando sai versão nova.
- Arquivos do Vite (`/assets/*`, com hash) vão com `cache-control: immutable` de 1 ano; `index.html` com `no-cache`.

## Regras para telas novas

- Tela nova = rota em `ui/router.ts` + `<KeepMounted active={...}>` em `App.tsx`.
- Abas = `<Segmented>`; conteúdo caro de recriar (iframe, listas longas) fica montado e escondido.
- Componente grande que abre por clique = `lazyWithPreload` + `preload()` no `whenIdle` ou no `onPointerEnter`.
- Algo que consulta o servidor periodicamente precisa parar quando a tela está escondida.
- Nada de biblioteca de CSS ou de roteamento: o pacote inicial tem que continuar pequeno.
