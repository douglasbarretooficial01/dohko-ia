import { cardapio } from "./cardapio.js";
import { clientes } from "./clientes.js";
import { contatos } from "./contatos.js";
import { estoque } from "./estoque.js";
import { orcamento } from "./orcamento.js";
import { salao } from "./salao.js";

/**
 * Modelos de negócio brasileiros prontos para o construtor: o app nasce funcionando
 * (dados salvos, Pix, WhatsApp) e o dono personaliza pelo chat ou trocando o CONFIG.
 */
export interface AppTemplate {
  key: string;
  name: string;
  emoji: string;
  description: string;
  /** O que o app salva e onde o dono vê (aparece na primeira mensagem do construtor). */
  howItWorks: string;
  /** Pedidos de mudança sugeridos depois que o app nasce. */
  suggestions: string[];
  html: string;
}

export const APP_TEMPLATES: AppTemplate[] = [
  {
    key: "salao",
    name: "Salão com agendamento",
    emoji: "💇",
    description: "Cliente escolhe serviço, dia e horário livre; você recebe o agendamento e o aviso no WhatsApp",
    howItWorks:
      'Os agendamentos (nome, WhatsApp, serviço, dia e hora) ficam na lista "agendamentos" do painel Dados. Os horários tomados vão para "publico_horarios", só com dia e hora, para o app esconder o que já está ocupado.',
    suggestions: ["Troque os serviços e preços pelos do meu salão", "Feche para almoço das 12h às 13h", "Adicione a escolha do profissional"],
    html: salao,
  },
  {
    key: "cardapio",
    name: "Cardápio com pedido e Pix",
    emoji: "🍔",
    description: "Cardápio digital com carrinho, entrega ou retirada, QR Code Pix com o valor e pedido no WhatsApp",
    howItWorks:
      'Cada pedido fica na lista "pedidos" do painel Dados. O Pix é gerado com o valor exato e cai direto na sua chave, sem taxa; o cliente manda o comprovante pelo WhatsApp.',
    suggestions: ["Troque os itens pelo meu cardápio", "Adicione fotos aos pratos", "Mostre se a loja está aberta ou fechada pelo horário"],
    html: cardapio,
  },
  {
    key: "orcamento",
    name: "Orçamentos",
    emoji: "🧾",
    description: "Monte orçamentos com itens, desconto e validade; salve, imprima em PDF e envie pelo WhatsApp",
    howItWorks:
      'Os orçamentos salvos ficam na lista "orcamentos" do painel Dados. Com a chave Pix no CONFIG, o orçamento mostra o QR Code da entrada de 50%.',
    suggestions: ["Coloque o logo e os dados da minha empresa", "Troque os itens prontos pelos meus serviços", "Mude a entrada para 30%"],
    html: orcamento,
  },
  {
    key: "clientes",
    name: "Cadastro de clientes",
    emoji: "🪪",
    description: "Ficha de cadastro com CPF validado, endereço pelo CEP e consentimento da LGPD",
    howItWorks:
      'Os cadastros ficam na lista "clientes" do painel Dados, só para você, prontos para exportar para o Excel. Use o link no celular do cliente ou num tablet no balcão.',
    suggestions: ["Tire o CPF e o endereço", "Adicione um campo de preferências do cliente", "Troque as cores pelas da minha marca"],
    html: clientes,
  },
  {
    key: "estoque",
    name: "Controle de estoque",
    emoji: "📦",
    description: "Entradas, saídas e ajustes da equipe, alerta de estoque baixo e valor do estoque",
    howItWorks:
      'Cada movimentação grava o estoque completo em "publico_estoque" (só produtos e quantidades, sem dados pessoais) e o histórico aparece no painel Dados. Quem tiver o link vê e lança: compartilhe só com a equipe.',
    suggestions: ["Troque os produtos pelos da minha loja", "Adicione categoria aos produtos", "Mostre uma lista de compras com o que está abaixo do mínimo"],
    html: estoque,
  },
  {
    key: "contatos",
    name: "Captação de contatos",
    emoji: "🎯",
    description: "Página de oferta para anúncios: nome, WhatsApp e interesse, com consentimento e origem da campanha",
    howItWorks:
      'Os contatos ficam na lista "contatos" do painel Dados, com a origem do anúncio (utm_source, utm_campaign) quando o link tiver. Exporte para o Excel e chame no WhatsApp.',
    suggestions: ["Troque a oferta e os benefícios pelos do meu negócio", "Adicione depoimentos de clientes", "Adicione uma contagem regressiva até o fim da promoção"],
    html: contatos,
  },
];

export const findAppTemplate = (key: string) => APP_TEMPLATES.find((t) => t.key === key) ?? null;

/** Lista para a tela de escolha (sem o HTML). */
export const appTemplateList = () => APP_TEMPLATES.map(({ html: _html, ...t }) => t);

/** Primeira mensagem do construtor depois de aplicar um modelo. */
export function templateIntro(t: AppTemplate) {
  return [
    `Criei o app **${t.name}** a partir do modelo pronto. Ele já funciona: teste na prévia ao lado.`,
    "",
    t.howItWorks,
    "",
    "Para deixar com a cara do seu negócio, peça aqui no chat (ex.: nome, preços, chave Pix, WhatsApp) ou troque os valores do `CONFIG`, no topo do código. Depois é só publicar.",
    "",
    `Sugestões: ${t.suggestions.map((s) => `"${s}"`).join(" · ")}`,
    "",
    "_Versão 1 do app gerada a partir do modelo, sem gastar créditos._",
  ].join("\n");
}
