import { extname } from "node:path";

export const MAX_FILE_BYTES = 25 * 1024 * 1024; // 25 MB
export const MAX_IMAGE_BYTES = 5 * 1024 * 1024; // 5 MB
/** Texto máximo por arquivo enviado ao modelo (~30 mil tokens). */
export const MAX_TEXT_CHARS = 120_000;
/** Estimativa de tokens por imagem (para a reserva de créditos). */
export const IMAGE_TOKENS = 1_200;
/** PDF escaneado (sem texto): páginas enviadas ao modelo como imagem, no máximo estas. */
export const MAX_PDF_PAGES = 10;
/** Largura de cada página renderizada (~150 dpi numa folha A4: legível para o modelo ler o texto). */
const PDF_PAGE_WIDTH = 1240;

const TEXT_EXT = new Set([".txt", ".md", ".csv", ".tsv", ".json", ".xml", ".html", ".htm", ".js", ".ts", ".py", ".sql", ".log", ".yaml", ".yml"]);
const IMAGE_MIME: Record<string, string> = { ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".webp": "image/webp", ".gif": "image/gif" };

export interface Extracted {
  kind: "text" | "image";
  mime: string;
  text: string | null;
  truncated: boolean;
  /** Imagem a guardar no lugar do arquivo enviado (foto grande reduzida; PDF escaneado: a primeira página). */
  data?: Buffer;
  /** PDF escaneado: cada página como JPEG. */
  pages?: Buffer[];
}

export interface ExtractOptions {
  /** PDF sem texto vira imagens das páginas (chat); sem isso responde PDF_SEM_TEXTO (base de conhecimento precisa de texto). */
  scannedPdfAsImages?: boolean;
}

export class UploadError extends Error {
  statusCode: number;
  constructor(message: string, statusCode = 415) {
    super(message);
    this.statusCode = statusCode;
  }
}

function clip(text: string) {
  const clean = text.replace(/\u0000/g, "").replace(/[ \t]+\n/g, "\n").replace(/\n{4,}/g, "\n\n\n").trim();
  return clean.length > MAX_TEXT_CHARS ? { text: clean.slice(0, MAX_TEXT_CHARS), truncated: true } : { text: clean, truncated: false };
}

/** Identifica o arquivo e extrai o texto (ou mantém a imagem) para enviar ao modelo. */
export async function extract(buf: Buffer, filename: string, mime: string, opts: ExtractOptions = {}): Promise<Extracted> {
  const ext = extname(filename).toLowerCase();
  if (buf.length > MAX_FILE_BYTES) throw new UploadError("ARQUIVO_MAIOR_QUE_25MB", 413);

  if (IMAGE_MIME[ext] || mime.startsWith("image/")) {
    const m = IMAGE_MIME[ext] ?? mime;
    if (!Object.values(IMAGE_MIME).includes(m)) throw new UploadError("FORMATO_DE_IMAGEM_NAO_SUPORTADO");
    if (buf.length > MAX_IMAGE_BYTES) {
      // foto de celular passa fácil de 5 MB: reduz para JPEG em vez de recusar (GIF não tem como reduzir sem perder a animação)
      const small = m === "image/gif" ? null : await shrinkImage(buf);
      if (!small || small.length > MAX_IMAGE_BYTES) throw new UploadError("IMAGEM_MAIOR_QUE_5MB", 413);
      return { kind: "image", mime: "image/jpeg", text: null, truncated: false, data: small };
    }
    return { kind: "image", mime: m, text: null, truncated: false };
  }

  if (ext === ".pdf" || mime === "application/pdf") {
    const { extractText, getDocumentProxy } = await import("unpdf");
    let text: string;
    let numPages: number;
    try {
      const pdf = await getDocumentProxy(new Uint8Array(buf));
      numPages = pdf.numPages;
      text = (await extractText(pdf, { mergePages: true })).text as string;
    } catch {
      throw new UploadError("PDF_ILEGIVEL", 422);
    }
    if (!text.trim()) {
      if (!opts.scannedPdfAsImages) throw new UploadError("PDF_SEM_TEXTO (provavelmente escaneado: envie como imagem)", 422);
      const pages = await renderPdfPages(buf, Math.min(numPages, MAX_PDF_PAGES));
      return { kind: "image", mime: "image/jpeg", text: null, truncated: numPages > MAX_PDF_PAGES, data: pages[0], pages };
    }
    return { kind: "text", mime: "application/pdf", ...clip(text) };
  }

  if (ext === ".docx") {
    const mammoth = (await import("mammoth")).default;
    try {
      const { value } = await mammoth.extractRawText({ buffer: buf });
      return { kind: "text", mime: "application/vnd.openxmlformats-officedocument.wordprocessingml.document", ...clip(value) };
    } catch {
      throw new UploadError("DOCX_ILEGIVEL", 422);
    }
  }

  if (ext === ".xlsx") {
    return { kind: "text", mime: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", ...clip(await xlsxToText(buf)) };
  }

  if (TEXT_EXT.has(ext) || mime.startsWith("text/")) {
    const text = buf.toString("utf8");
    if (text.includes("���")) throw new UploadError("ARQUIVO_NAO_E_TEXTO");
    return { kind: "text", mime: mime || "text/plain", ...clip(text) };
  }

  throw new UploadError("FORMATO_NAO_SUPORTADO (use PDF, DOCX, XLSX, CSV, TXT, MD, JSON ou imagem)");
}

/** Renderiza as primeiras páginas do PDF como JPEG, para o modelo ler um documento escaneado. */
async function renderPdfPages(buf: Buffer, count: number): Promise<Buffer[]> {
  const { renderPageAsImage } = await import("unpdf");
  const pages: Buffer[] = [];
  try {
    for (let n = 1; n <= count; n++) {
      // cópia a cada página: o PDF.js pode transferir (e esvaziar) o buffer recebido
      const jpg = await renderPageAsImage(new Uint8Array(buf), n, {
        canvasImport: () => import("@napi-rs/canvas"),
        width: PDF_PAGE_WIDTH,
        format: "jpeg",
        quality: 0.8,
      });
      pages.push(Buffer.from(jpg));
    }
  } catch {
    throw new UploadError("PDF_ILEGIVEL", 422);
  }
  if (pages.some((p) => p.length > MAX_IMAGE_BYTES)) throw new UploadError("IMAGEM_MAIOR_QUE_5MB", 413);
  return pages;
}

/** Lado maior da foto reduzida (os modelos de visão reduzem para menos que isso de qualquer forma). */
const MAX_IMAGE_SIDE = 2048;

/** Reduz uma foto grande para JPEG; null se não der para ler a imagem. */
async function shrinkImage(buf: Buffer): Promise<Buffer | null> {
  try {
    const { createCanvas, loadImage } = await import("@napi-rs/canvas");
    const img = await loadImage(buf);
    const scale = Math.min(1, MAX_IMAGE_SIDE / Math.max(img.width, img.height));
    const w = Math.max(1, Math.round(img.width * scale));
    const h = Math.max(1, Math.round(img.height * scale));
    const canvas = createCanvas(w, h);
    const ctx = canvas.getContext("2d");
    ctx.fillStyle = "#fff"; // PNG com transparência: fundo branco no JPEG
    ctx.fillRect(0, 0, w, h);
    ctx.drawImage(img, 0, 0, w, h);
    return await canvas.encode("jpeg", 85);
  } catch {
    return null;
  }
}

/** Converte cada aba da planilha em linhas separadas por " | " (valores calculados, não fórmulas). */
async function xlsxToText(buf: Buffer) {
  const ExcelJS = (await import("exceljs")).default;
  const wb = new ExcelJS.Workbook();
  try {
    await wb.xlsx.load(buf as any);
  } catch {
    throw new UploadError("XLSX_ILEGIVEL", 422);
  }
  const cell = (v: any): string => {
    if (v == null) return "";
    if (v instanceof Date) return v.toISOString().slice(0, 10);
    if (typeof v === "object") {
      if ("result" in v) return cell(v.result); // fórmula → valor calculado
      if ("text" in v) return String(v.text); // hiperlink
      if ("richText" in v) return v.richText.map((r: any) => r.text).join("");
      if ("error" in v) return String(v.error);
    }
    return String(v).replace(/\s+/g, " ").trim();
  };
  const parts: string[] = [];
  wb.eachSheet((ws) => {
    const rows: string[] = [];
    ws.eachRow({ includeEmpty: false }, (row) => {
      const values = (row.values as any[]).slice(1).map(cell);
      while (values.length && values.at(-1) === "") values.pop();
      if (values.length) rows.push(values.join(" | "));
    });
    if (rows.length) parts.push(`## Aba: ${ws.name}\n${rows.join("\n")}`);
  });
  if (!parts.length) throw new UploadError("PLANILHA_VAZIA", 422);
  return parts.join("\n\n");
}

/** Bloco de texto do anexo como o modelo recebe. */
export function attachmentBlock(a: { name: string; text_content: string | null; truncated: boolean }) {
  return `\n\n<arquivo nome="${a.name.replace(/"/g, "'")}"${a.truncated ? ' cortado="sim"' : ""}>\n${a.text_content ?? ""}\n</arquivo>`;
}

export function slugify(s: string) {
  return (
    s
      .normalize("NFD")
      .replace(/[̀-ͯ]/g, "")
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .slice(0, 40)
      .replace(/^-+|-+$/g, "") || "app"
  );
}
