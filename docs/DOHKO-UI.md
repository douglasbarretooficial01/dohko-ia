# Dohko UI: layout padrão da interface

Camada leve de layout e navegação da Dohko IA, sem biblioteca externa (React puro + CSS).
Fica em `web/src/ui/`. As cores vêm do kit Dohko UI (`web/src/dohko`, tokens `--dk-*`/`--nx-*`), mapeadas para as
classes do app em `web/src/styles.css`. O laranja da Dohko IA fica só no ícone do app e no favicon.

## Paleta de cores

Uma paleta só, do kit Dohko UI: azul = ação (um botão principal por área), verde = deu certo, amarelo = esperando,
vermelho = falhou. Todo texto com contraste AA (4,5:1 ou mais). Nenhuma cor solta no CSS: só variáveis.

| Papel | Interface (kit) | Apps do construtor | Claro | Escuro |
|---|---|---|---|---|
| Ação (botão principal) | `--dk-primary` | `--cor` (troca pelo `CONFIG.cor`) | `#256489` | `#0B7FB5` |
| Texto sobre a ação | `--dk-card` | `--cor-txt` | `#FFFFFF` | `#FFFFFF` |
| Fundo da página | `--nx-fundo` | `--fundo` | `#F3F3F6` (apps) | `#0B1220` |
| Cartão | `--dk-card` | `--card` | `#FFFFFF` | `#131C2E` |
| Superfície suave | `--dk-soft-2` | `--suave` | `#EDEEF0` | `#18233A` |
| Título | `--dk-title` | `--titulo` | `#191C1E` | `#F1F5F9` |
| Texto | `--dk-text` | `--texto` | `#242628` | `#E2E8F0` |
| Texto secundário | `--dk-text-muted` | `--muted` | `#41474D` | `#94A3B8` |
| Linha / borda | `--dk-border` / `--dk-border-strong` | `--linha` / `--linha-forte` | `#D7DDE4` / `#BCC2C8` | `#243149` / `#33425F` |
| Sucesso (fundo / texto) | `--dk-ok-bg` / `--dk-ok-text` | `--ok-bg` / `--ok-txt` | `#DCFCE7` / `#166534` | 14% verde / `#86EFAC` |
| Aviso (fundo / texto) | `--dk-warn-bg` / `--dk-warn-text` | `--aviso-bg` / `--aviso-txt` | `#FEF3C7` / `#92400E` | 14% âmbar / `#FCD34D` |
| Erro (fundo / texto) | `--dk-error-bg` / `--dk-error-text` | `--erro-bg` / `--erro-txt` | `#FEE2E2` / `#991B1B` | 14% vermelho / `#FCA5A5` |
| Informação (fundo / texto) | `--dk-info-bg` / `--dk-info-text` | `--info-bg` / `--info-txt` | `#E0F2FE` / `#075985` | 14% azul / `#7DD3FC` |
| Botão de WhatsApp | `--dk-whatsapp-btn` | `--zap` | `#0E8048` | `#0E8048` |
| Gráficos | `--dk-viz-1…6`, `--dk-viz-ord-1…4` | — | ver `dohko-ui.css` | ver `dohko-ui.css` |

- **Paleta "Cores"** (padrão `dohko-ui-padrao`): botão de sol no rodapé do menu, ao lado de "Trocar a senha" e "Sair".
  Cada pessoa escolhe a cor do menu (12 cores, padrão ardósia `#2E3A48`) e do fundo (12 tons claros, padrão `#D8E4EF`),
  ou qualquer cor no "+". Fica salvo só no navegador (`dk-cor-menu`, `dk-cor-fundo`). Menu em cor viva ganha texto branco,
  menu claro ganha texto escuro (`data-dk-menu` no `<html>`), e fundo escuro demais é clareado. Código em `web/src/ui/cores.ts`
  (aplicado em `main.tsx` antes do primeiro desenho) e `web/src/ui/CoresButton.tsx`; estilos `.dk-paleta` vêm de `dohko/dohko-tema.css`.
- **Interface da Dohko IA**: tokens do kit (cópia em `web/src/dohko`, não edite à mão). Escuro só com `data-theme="dark"` no `<html>`.
- **Apps do construtor** (modelos prontos e apps gerados): fonte única em `src/app-templates/palette.ts`. O CSS dos
  modelos e a instrução do construtor (`BUILDER_SYSTEM`) saem dali. A cor do negócio (`CONFIG.cor`) troca só `--cor` e
  precisa de contraste AA com texto branco. `test/palette.test.ts` confere contraste e que nenhum modelo usa cor solta.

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
