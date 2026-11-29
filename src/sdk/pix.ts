/**
 * Pix "copia e cola" (BR Code estático, padrão EMV do Banco Central).
 * Sem gateway nem taxa: o pagamento cai direto na chave Pix do lojista.
 * Esta função não pode usar nada de fora dela: é copiada como texto para o SDK dos apps.
 */
export function pixPayload(o: { chave: string; nome: string; cidade: string; valor?: number; txid?: string; mensagem?: string }): string {
  const clean = (s: string, max: number) =>
    String(s || "")
      .normalize("NFD")
      .replace(/[̀-ͯ]/g, "")
      .replace(/[^A-Za-z0-9 .,\-@/*]/g, "")
      .trim()
      .slice(0, max);
  const f = (id: string, v: string) => id + String(v.length).padStart(2, "0") + v;
  const chave = String(o.chave || "").trim();
  if (!chave) throw new Error("Informe a chave Pix");
  const info = o.mensagem ? f("02", clean(o.mensagem, 50)) : "";
  const conta = f("00", "br.gov.bcb.pix") + f("01", chave) + info;
  const txid = (String(o.txid || "").replace(/[^A-Za-z0-9]/g, "").slice(0, 25)) || "***";
  let p =
    f("00", "01") +
    f("26", conta) +
    f("52", "0000") +
    f("53", "986") +
    (o.valor && o.valor > 0 ? f("54", o.valor.toFixed(2)) : "") +
    f("58", "BR") +
    f("59", clean(o.nome, 25) || "RECEBEDOR") +
    f("60", clean(o.cidade, 15) || "BRASIL") +
    f("62", f("05", txid)) +
    "6304";
  let crc = 0xffff;
  for (let i = 0; i < p.length; i++) {
    crc ^= p.charCodeAt(i) << 8;
    for (let j = 0; j < 8; j++) crc = crc & 0x8000 ? ((crc << 1) ^ 0x1021) & 0xffff : (crc << 1) & 0xffff;
  }
  p += crc.toString(16).toUpperCase().padStart(4, "0");
  return p;
}
