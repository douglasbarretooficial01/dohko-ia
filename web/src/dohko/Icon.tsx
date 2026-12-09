import sprite from "./dohko-icons.svg?url";

/** Nomes do sprite da Dohko UI (dohko-icons.svg). Falta um? Use o mais parecido; nada de emoji nem outra biblioteca. */
export type IconName =
  | "check" | "check-circle" | "x" | "x-circle" | "refresh" | "alert" | "rocket" | "search" | "clock" | "clipboard"
  | "message" | "messages" | "bot" | "sparkles" | "save" | "settings" | "wrench" | "trash" | "users" | "user" | "user-plus"
  | "pencil" | "smartphone" | "monitor" | "eye" | "lock" | "key" | "zap" | "chart" | "dashboard" | "globe" | "image"
  | "file" | "file-text" | "paperclip" | "send" | "external" | "copy" | "link" | "list" | "chevron-left" | "chevron-right"
  | "chevron-down" | "plus" | "more" | "download" | "upload" | "help" | "info" | "wallet" | "package" | "receipt"
  | "scale" | "graduation-cap" | "heart-pulse" | "building" | "id-card" | "flag" | "calendar" | "calculator" | "log-out"
  | "circle-dot" | "minus" | "star" | "arrow-right" | "stop" | "badge-check" | "life-buoy" | "inbox" | "folder" | "pie" | "trending-up"
  | "stethoscope" | "briefcase" | "phone" | "mail" | "tag" | "lightbulb" | "handshake" | "landmark" | "book-open";

type Size = "sm" | "md" | "lg" | "xl";

/** Ícone do kit: herda a cor do texto. Decorativo por padrão; passe `label` quando o ícone for o único conteúdo. */
export function Icon({ name, size, label, className }: { name: IconName; size?: Size; label?: string; className?: string }) {
  const cls = ["dk-ic", size ? `dk-ic--${size}` : "", className ?? ""].filter(Boolean).join(" ");
  return (
    <svg className={cls} aria-hidden={label ? undefined : true} role={label ? "img" : undefined} aria-label={label}>
      <use href={`${sprite}#i-${name}`} />
    </svg>
  );
}

/**
 * Os modelos de app e os especialistas guardam um emoji no banco (dado antigo, continua igual).
 * Na interface ele vira o ícone equivalente do kit.
 */
const EMOJI_ICON: Record<string, IconName> = {
  "🤖": "bot", "📊": "chart", "✍️": "pencil", "✍": "pencil", "💬": "message", "📱": "smartphone", "⚖️": "scale", "⚖": "scale",
  "🧾": "receipt", "🏥": "heart-pulse", "🏠": "building", "🛒": "package", "🎓": "graduation-cap", "🔧": "wrench",
  "💇": "calendar", "🍔": "receipt", "🪪": "id-card", "📦": "package", "🎯": "flag", "📋": "clipboard", "⚡": "zap",
  "📄": "file-text", "💼": "briefcase", "📈": "trending-up", "💰": "wallet", "📞": "phone", "✉️": "mail", "📧": "mail",
  "💡": "lightbulb", "🤝": "handshake", "🏛️": "landmark", "📚": "book-open", "👥": "users", "🩺": "stethoscope",
  "✨": "sparkles", "📣": "messages", "🗣️": "users", "🗣": "users", "♿": "eye",
};

export function iconForEmoji(emoji: string | null | undefined, fallback: IconName = "bot"): IconName {
  if (!emoji) return fallback;
  return EMOJI_ICON[emoji] ?? EMOJI_ICON[emoji.replace(/️/g, "")] ?? fallback;
}
