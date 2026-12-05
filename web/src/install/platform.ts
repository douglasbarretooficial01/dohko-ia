// Descobre em qual sistema e navegador a pessoa está, para mostrar o passo a passo certo
// de instalação da Dohko IA como app. Função pura (testada em test/install-platform.test.ts).

export type InstallTarget =
  | "windows-edge"
  | "windows-chrome"
  | "mac-safari"
  | "mac-chrome"
  | "mac-edge"
  | "iphone"
  | "android"
  | "firefox"
  | "other";

export interface UaInfo {
  userAgent: string;
  platform?: string; // navigator.platform (ou userAgentData.platform)
  maxTouchPoints?: number;
}

export function detectInstallTarget({ userAgent: ua, platform = "", maxTouchPoints = 0 }: UaInfo): InstallTarget {
  const isEdge = /Edg\//.test(ua);
  const isFirefox = /Firefox\/|FxiOS\//.test(ua);
  const isChrome = /Chrome\/|CriOS\//.test(ua) && !isEdge && !/OPR\//.test(ua);
  // iPad moderno se apresenta como Mac; o toque denuncia
  const isIOS = /iPhone|iPad|iPod/.test(ua) || (/Macintosh/.test(ua) && maxTouchPoints > 1);
  if (isIOS) return "iphone";
  if (/Android/.test(ua)) return "android";
  if (isFirefox) return "firefox";
  const isMac = /Macintosh|Mac OS X/.test(ua) || /^mac/i.test(platform);
  const isWindows = /Windows/.test(ua) || /^win/i.test(platform);
  if (isMac) {
    if (isEdge) return "mac-edge";
    if (isChrome) return "mac-chrome";
    if (/Safari\//.test(ua)) return "mac-safari";
  }
  if (isWindows) {
    if (isEdge) return "windows-edge";
    if (isChrome) return "windows-chrome";
  }
  return "other";
}

export interface InstallGuide {
  title: string;
  steps: string[];
  note?: string;
}

export const INSTALL_GUIDES: Record<InstallTarget, InstallGuide> = {
  "windows-edge": {
    title: "Windows · Microsoft Edge",
    steps: [
      "Clique no ícone de instalar (um quadrado com +) no fim da barra de endereço.",
      "Ou abra o menu ⋯ → Aplicativos → Instalar este site como um aplicativo.",
      "Confirme em Instalar. A Dohko IA abre em janela própria e fica no Menu Iniciar; se quiser, fixe na barra de tarefas.",
    ],
  },
  "windows-chrome": {
    title: "Windows · Google Chrome",
    steps: [
      "Clique no ícone de instalar (um monitor com seta) no fim da barra de endereço.",
      "Ou abra o menu ⋮ → Transmitir, salvar e compartilhar → Instalar página como app.",
      "Confirme em Instalar. A Dohko IA aparece no Menu Iniciar e na área de trabalho; se quiser, fixe na barra de tarefas.",
    ],
  },
  "mac-safari": {
    title: "Mac · Safari",
    steps: [
      "Na barra de menus, clique em Arquivo → Adicionar ao Dock (ou no botão Compartilhar → Adicionar ao Dock).",
      "Confirme o nome \"Dohko IA\" e clique em Adicionar.",
      "Pronto: a Dohko IA fica no Dock e na pasta Aplicativos, e abre em janela própria.",
    ],
    note: "Precisa do macOS Sonoma (14) ou mais novo. Em versões antigas, use o Chrome ou o Edge.",
  },
  "mac-chrome": {
    title: "Mac · Google Chrome",
    steps: [
      "Clique no ícone de instalar (um monitor com seta) no fim da barra de endereço.",
      "Ou abra o menu ⋮ → Transmitir, salvar e compartilhar → Instalar página como app.",
      "Confirme em Instalar. A Dohko IA vai para a pasta Aplicativos do Chrome; arraste para o Dock se quiser.",
    ],
  },
  "mac-edge": {
    title: "Mac · Microsoft Edge",
    steps: [
      "Clique no ícone de instalar no fim da barra de endereço.",
      "Ou abra o menu ⋯ → Aplicativos → Instalar este site como um aplicativo.",
      "Confirme em Instalar e, se quiser, mantenha a Dohko IA no Dock.",
    ],
  },
  iphone: {
    title: "iPhone e iPad · Safari",
    steps: [
      "Toque no botão Compartilhar (quadrado com seta para cima).",
      "Escolha Adicionar à Tela de Início.",
      "Toque em Adicionar. A Dohko IA aparece como app na tela inicial.",
    ],
  },
  android: {
    title: "Android · Chrome",
    steps: ["Abra o menu ⋮ do Chrome.", "Toque em Instalar app (ou Adicionar à tela inicial).", "Confirme em Instalar."],
  },
  firefox: {
    title: "Firefox",
    steps: [
      "O Firefox ainda não instala sites como app no computador.",
      "Abra a Dohko IA no Google Chrome ou no Microsoft Edge (Windows e Mac) ou no Safari (Mac) e clique em Instalar Dohko IA de novo.",
    ],
  },
  other: {
    title: "Seu navegador",
    steps: [
      "No Windows, use o Microsoft Edge ou o Google Chrome: menu → Instalar Dohko IA (ou o ícone de instalar na barra de endereço).",
      "No Mac, use o Safari: Arquivo → Adicionar ao Dock. Ou o Chrome: menu ⋮ → Transmitir, salvar e compartilhar → Instalar página como app.",
    ],
  },
};
