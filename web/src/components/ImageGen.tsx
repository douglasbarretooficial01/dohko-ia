import { useState } from "react";
import type { AspectRatio, AttachmentRef, ImageChoice, ImageMode, ImagesInfo } from "../api";
import { Icon } from "../dohko/Icon";

const KEY = "dohko:image";
const NEXT: Record<ImageMode, ImageMode> = { auto: "on", on: "off", off: "auto" };
const HELP: Record<ImageMode, string> = {
  auto: 'A Dohko cria uma imagem quando você pede ("crie uma imagem de…", "faça um logo…"). Clique para que toda mensagem vire imagem.',
  on: "Toda mensagem vira uma imagem. Clique para nunca gerar imagens.",
  off: "Nunca gera imagens. Clique para voltar ao automático.",
};
const ASPECT_LABEL: Record<AspectRatio, string> = {
  "1:1": "Quadrado 1:1 (post)",
  "16:9": "Paisagem 16:9 (banner)",
  "9:16": "Vertical 9:16 (story)",
  "4:3": "Paisagem 4:3",
  "3:4": "Retrato 3:4",
};

/** Preferências de imagem (modo, modelo e formato), guardadas no navegador. */
export function useImagePrefs() {
  const [prefs, setPrefs] = useState<ImageChoice>(() => {
    try {
      const v = JSON.parse(localStorage.getItem(KEY) ?? "{}");
      return {
        image: v.image === "on" || v.image === "off" ? v.image : "auto",
        imageModel: typeof v.imageModel === "string" ? v.imageModel : "auto",
        aspectRatio: ASPECT_LABEL[v.aspectRatio as AspectRatio] ? v.aspectRatio : "1:1",
      };
    } catch {
      return { image: "auto", imageModel: "auto", aspectRatio: "1:1" };
    }
  });
  const update = (p: Partial<ImageChoice>) => {
    setPrefs((cur) => {
      const next = { ...cur, ...p };
      try {
        localStorage.setItem(KEY, JSON.stringify(next));
      } catch {
        /* sem storage disponível */
      }
      return next;
    });
  };
  return [prefs, update] as const;
}

/** Escolha válida para o catálogo atual (modelo salvo que saiu do catálogo volta para o automático). */
export function imageChoiceFor(prefs: ImageChoice, info?: ImagesInfo): ImageChoice {
  if (!info) return { ...prefs, image: "off" };
  const okModel = prefs.imageModel === "auto" || info.models.some((m) => m.id === prefs.imageModel);
  return { ...prefs, imageModel: okModel ? prefs.imageModel : "auto" };
}

/** Botão do composer: automático → sempre → desligado. Acende quando a mensagem vai virar imagem. */
export function ImageToggle({ mode, onChange, willGenerate }: { mode: ImageMode; onChange: (m: ImageMode) => void; willGenerate: boolean }) {
  return (
    <button
      type="button"
      className={`web-btn ${mode} ${willGenerate ? "active" : ""}`}
      onClick={() => onChange(NEXT[mode])}
      title={HELP[mode] + (willGenerate ? " Esta mensagem vai gerar uma imagem." : "")}
      aria-label={mode === "auto" ? "Imagem: automático" : mode === "on" ? "Imagem: sempre" : "Imagem: desligada"}
    >
      <Icon name="image" size="sm" /> <span className="web-btn-label">{mode === "off" ? "Sem imagem" : willGenerate || mode === "on" ? "Imagem" : "Auto"}</span>
    </button>
  );
}

/** Modelo e formato da imagem: aparecem quando a mensagem vai gerar imagem. */
export function ImageOptions({ info, prefs, onChange }: { info: ImagesInfo; prefs: ImageChoice; onChange: (p: Partial<ImageChoice>) => void }) {
  const def = info.models.find((m) => m.id === info.defaultModel);
  return (
    <div className="image-options">
      <select
        className="image-select"
        value={prefs.imageModel}
        onChange={(e) => onChange({ imageModel: e.target.value })}
        aria-label="Modelo de imagem"
        title={info.models.find((m) => m.id === prefs.imageModel)?.description ?? "A Dohko escolhe o modelo de imagem"}
      >
        <option value="auto">Automático{def ? ` (${def.label})` : ""}</option>
        {info.models.map((m) => (
          <option key={m.id} value={m.id} title={m.description}>
            {m.label}
          </option>
        ))}
      </select>
      <select className="image-select" value={prefs.aspectRatio} onChange={(e) => onChange({ aspectRatio: e.target.value as AspectRatio })} aria-label="Formato da imagem">
        {info.aspectRatios.map((a) => (
          <option key={a} value={a}>
            {ASPECT_LABEL[a] ?? a}
          </option>
        ))}
      </select>
    </div>
  );
}

/** Imagens geradas pela Dohko, grandes, com botão de baixar. */
export function GeneratedImages({ images }: { images: AttachmentRef[] }) {
  return (
    <div className="gen-images">
      {images.map((a) => (
        <figure key={a.id} className="gen-image">
          <a href={`/api/attachments/${a.id}`} target="_blank" rel="noopener noreferrer" title="Abrir em tamanho real">
            <img src={`/api/attachments/${a.id}`} alt="Imagem gerada pela Dohko" loading="lazy" />
          </a>
          <figcaption>
            <a className="btn ghost sm" href={`/api/attachments/${a.id}`} download={a.name}>
              <Icon name="download" size="sm" /> Baixar
            </a>
          </figcaption>
        </figure>
      ))}
    </div>
  );
}
