import type { BillingProvider, PaymentMethod } from "../types";

const DISPOSABLE_DOMAINS = new Set([
  "mailinator.com",
  "guerrillamail.com",
  "guerrillamail.net",
  "guerrillamail.org",
  "sharklasers.com",
  "tempmail.com",
  "tempmail.net",
  "tempmail.org",
  "temp-mail.org",
  "temp-mail.io",
  "10minutemail.com",
  "10minutemail.net",
  "yopmail.com",
  "yopmail.fr",
  "trashmail.com",
  "getnada.com",
  "dispostable.com",
  "mohmal.com",
  "fakemail.net",
  "fakeinbox.com",
  "burnermail.io",
  "maildrop.cc",
  "throwawaymail.com",
  "throwaway.email",
  "tmpmail.org",
  "dropmail.me",
  "example.com",
  "test.com",
]);

const DISPOSABLE_KEYWORDS = [
  "tempmail",
  "temp-mail",
  "guerrilla",
  "mailinator",
  "yopmail",
  "trashmail",
  "throwaway",
  "fakemail",
  "burnermail",
  "disposable",
  "10minute",
  "minutemail",
];

const SUSPICIOUS_TLDS = new Set([
  "tk", "ml", "ga", "cf", "gq", "xyz", "top", "click", "loan", "work", "pw", "buzz", "icu", "cfd", "sbs",
]);

const TRUSTED_PUBLIC_PROVIDERS = new Set([
  "gmail.com",
  "googlemail.com",
  "outlook.com",
  "outlook.com.br",
  "hotmail.com",
  "hotmail.com.br",
  "live.com",
  "live.com.br",
  "msn.com",
  "icloud.com",
  "me.com",
  "mac.com",
  "yahoo.com",
  "yahoo.com.br",
  "uol.com.br",
  "bol.com.br",
  "terra.com.br",
  "globo.com",
  "ig.com.br",
  "proton.me",
  "protonmail.com",
  "zoho.com",
  "fastmail.com",
]);

const COMPOUND_SUFFIXES = new Set([
  "com.br", "org.br", "net.br", "gov.br", "edu.br", "eng.br", "arq.br", "co.uk", "com.au", "com.pt",
]);

const VALID_BR_DDDS = new Set([
  "11", "12", "13", "14", "15", "16", "17", "18", "19",
  "21", "22", "24", "27", "28",
  "31", "32", "33", "34", "35", "37", "38",
  "41", "42", "43", "44", "45", "46", "47", "48", "49",
  "51", "53", "54", "55",
  "61", "62", "63", "64", "65", "66", "67", "68", "69",
  "71", "73", "74", "75", "77", "79",
  "81", "82", "83", "84", "85", "86", "87", "88", "89",
  "91", "92", "93", "94", "95", "96", "97", "98", "99",
]);

const KNOWN_TEST_CARD_PREFIXES = [
  "424242", "400000", "400005", "400002", "400010", "401288", "411111", "422222", "444433",
  "555555", "510510", "520082", "510008", "543111", "222300", "222100",
  "378282", "371449", "378734", "601111", "601100", "305693", "385200", "353011", "356600",
];

const ELO_PREFIXES = [
  "401178", "401179", "431274", "438935", "451416", "457393", "457631", "457632",
  "504175", "627780", "636297", "636368", "650031", "650485", "650541", "650901", "651652", "655000",
];

export function extractRegistrableDomain(domain: string): string {
  const labels = domain.trim().toLowerCase().split(".").filter(Boolean);
  if (labels.length <= 2) return labels.join(".");
  const lastTwo = labels.slice(-2).join(".");
  if (COMPOUND_SUFFIXES.has(lastTwo) && labels.length >= 3) {
    return labels.slice(-3).join(".");
  }
  return lastTwo;
}

export function validateReliableEmail(raw: string): { ok: boolean; error?: string } {
  const email = raw.trim().toLowerCase();
  if (!/^[a-z0-9._%+-]{1,64}@[a-z0-9.-]+\.[a-z]{2,24}$/.test(email)) {
    return { ok: false, error: "Informe um e-mail válido." };
  }
  const [, domain] = email.split("@");
  const labels = domain.split(".");
  const tld = labels[labels.length - 1];
  if (SUSPICIOUS_TLDS.has(tld)) {
    return { ok: false, error: "Domínios descartáveis ou pouco confiáveis não são permitidos." };
  }
  const registrable = extractRegistrableDomain(domain);
  if (
    DISPOSABLE_DOMAINS.has(domain) ||
    DISPOSABLE_DOMAINS.has(registrable) ||
    DISPOSABLE_KEYWORDS.some((kw) => domain.includes(kw))
  ) {
    return {
      ok: false,
      error: "E-mails temporários não são permitidos. Use Gmail, Outlook, iCloud, Yahoo, UOL, Proton ou corporativo.",
    };
  }
  if (domain !== registrable && TRUSTED_PUBLIC_PROVIDERS.has(registrable)) {
    return { ok: false, error: "Subdomínios de provedores públicos de e-mail não são permitidos." };
  }
  if (!TRUSTED_PUBLIC_PROVIDERS.has(registrable)) {
    const rootName = registrable.split(".")[0];
    if (rootName.length < 3 || /^\d+$/.test(rootName)) {
      return { ok: false, error: "Domínio de e-mail pouco confiável. Use um provedor conhecido ou corporativo." };
    }
  }
  return { ok: true };
}

export function formatCpf(raw: string): string {
  const d = raw.replace(/\D+/g, "").slice(0, 11);
  if (d.length <= 3) return d;
  if (d.length <= 6) return d.slice(0, 3) + "." + d.slice(3);
  if (d.length <= 9) return d.slice(0, 3) + "." + d.slice(3, 6) + "." + d.slice(6);
  return d.slice(0, 3) + "." + d.slice(3, 6) + "." + d.slice(6, 9) + "-" + d.slice(9);
}

export function isValidCpf(raw: string): boolean {
  const d = raw.replace(/\D+/g, "");
  if (d.length !== 11 || /^(\d)\1{10}$/.test(d)) return false;
  let sum1 = 0;
  for (let i = 0; i < 9; i++) sum1 += Number(d[i]) * (10 - i);
  const d1 = (sum1 * 10) % 11 === 10 ? 0 : (sum1 * 10) % 11;
  if (Number(d[9]) !== d1) return false;
  let sum2 = 0;
  for (let i = 0; i < 10; i++) sum2 += Number(d[i]) * (11 - i);
  const d2 = (sum2 * 10) % 11 === 10 ? 0 : (sum2 * 10) % 11;
  return Number(d[10]) === d2;
}

export function formatBrazilPhone(raw: string): string {
  let d = raw.replace(/\D+/g, "");
  if (d.startsWith("55") && d.length > 11) d = d.slice(2);
  d = d.slice(0, 11);
  if (d.length <= 2) return d.length ? "(" + d : "";
  if (d.length <= 6) return "(" + d.slice(0, 2) + ") " + d.slice(2);
  if (d.length <= 10) return "(" + d.slice(0, 2) + ") " + d.slice(2, 6) + "-" + d.slice(6);
  return "(" + d.slice(0, 2) + ") " + d.slice(2, 7) + "-" + d.slice(7);
}

export function isValidBrazilPhone(raw: string): boolean {
  let d = raw.replace(/\D+/g, "");
  if (d.startsWith("55") && (d.length === 12 || d.length === 13)) d = d.slice(2);
  if (d.length !== 10 && d.length !== 11) return false;
  const ddd = d.slice(0, 2);
  const local = d.slice(2);
  if (!VALID_BR_DDDS.has(ddd)) return false;
  if (d.length === 11 && !local.startsWith("9")) return false;
  if (/^(\d)\1+$/.test(local)) return false;
  return true;
}

export type CardBrand = "visa" | "mastercard" | "elo" | "amex" | "hipercard" | "diners" | "discover" | null;

export function detectCardBrand(raw: string): CardBrand {
  const d = raw.replace(/\D+/g, "");
  if (!d) return null;
  if (ELO_PREFIXES.some((p) => d.startsWith(p))) return "elo";
  if (d.startsWith("606282") || d.startsWith("3841")) return "hipercard";
  if (d.startsWith("34") || d.startsWith("37")) return "amex";
  if (d.startsWith("4")) return "visa";
  const first2 = Number(d.slice(0, 2));
  const first4 = Number(d.slice(0, 4));
  if ((first2 >= 51 && first2 <= 55) || (first4 >= 2221 && first4 <= 2720)) return "mastercard";
  if (d.startsWith("36") || d.startsWith("38") || d.startsWith("300") || d.startsWith("305")) return "diners";
  if (d.startsWith("6011") || d.startsWith("65")) return "discover";
  return null;
}

export function formatCardNumber(raw: string): string {
  const d = raw.replace(/\D+/g, "").slice(0, 19);
  return d.replace(/(\d{4})(?=\d)/g, "$1 ").trim();
}

export function isLuhnValid(raw: string): boolean {
  const d = raw.replace(/\D+/g, "");
  if (d.length < 13 || d.length > 19) return false;
  let sum = 0;
  let dbl = false;
  for (let i = d.length - 1; i >= 0; i--) {
    let n = Number(d[i]);
    if (dbl) {
      n *= 2;
      if (n > 9) n -= 9;
    }
    sum += n;
    dbl = !dbl;
  }
  return sum % 10 === 0;
}

export function isKnownTestCard(raw: string): boolean {
  const d = raw.replace(/\D+/g, "");
  if (KNOWN_TEST_CARD_PREFIXES.some((p) => d.startsWith(p))) return true;
  if (/(\d)\1{5,}/.test(d)) return true;
  if (/(\d\d)\1{3,}/.test(d)) return true;
  return ["012345", "123456", "234567", "345678", "456789", "987654", "876543", "765432", "654321"].some((seq) =>
    d.includes(seq)
  );
}

export function formatCardExpiry(raw: string): string {
  const d = raw.replace(/\D+/g, "").slice(0, 4);
  if (d.length <= 2) return d;
  return d.slice(0, 2) + "/" + d.slice(2);
}

export function parseCardExpiry(raw: string): { month: number; year: number } | null {
  const m = raw.trim().match(/^(\d{2})\/(\d{2}|\d{4})$/);
  if (!m) return null;
  const month = Number(m[1]);
  let year = Number(m[2]);
  if (year < 100) year += 2000;
  if (month < 1 || month > 12) return null;
  return { month, year };
}

export function computeDeviceFingerprint(): string {
  try {
    const parts = [
      typeof navigator !== "undefined" ? navigator.userAgent : "na",
      typeof navigator !== "undefined" ? navigator.language : "na",
      typeof navigator !== "undefined" ? String(navigator.hardwareConcurrency ?? "") : "na",
      typeof screen !== "undefined" ? screen.width + "x" + screen.height + "x" + screen.colorDepth : "na",
      Intl.DateTimeFormat().resolvedOptions().timeZone ?? "na",
    ].join("|");
    let h1 = 0x811c9dc5;
    let h2 = 0x01000193;
    for (let i = 0; i < parts.length; i++) {
      const ch = parts.charCodeAt(i);
      h1 ^= ch;
      h1 = Math.imul(h1, 0x01000193);
      h2 ^= ch + (i & 0xff);
      h2 = Math.imul(h2, 0x85ebca6b);
    }
    return "dfp_" + (h1 >>> 0).toString(16).padStart(8, "0") + (h2 >>> 0).toString(16).padStart(8, "0");
  } catch {
    return "dfp_fallback";
  }
}

export const PIX_STRIPE_MAX_BRL = 160;

/**
 * Roteamento automático de gateway de pagamento:
 * - Cartão de crédito -> ASAAS
 * - Pix <= R$ 160,00 -> STRIPE
 * - Pix >  R$ 160,00 -> ASAAS
 * - Boleto -> ASAAS
 */
export function selectPaymentProvider(paymentMethod: PaymentMethod, amountBrl: number): BillingProvider {
  if (paymentMethod === "CREDIT_CARD") return "ASAAS";
  if (paymentMethod === "BOLETO") return "ASAAS";
  if (paymentMethod === "PIX") {
    return amountBrl <= PIX_STRIPE_MAX_BRL ? "STRIPE" : "ASAAS";
  }
  return "ASAAS";
}

export function getGatewayRoutingLabel(paymentMethod: PaymentMethod, amountBrl: number): string {
  const provider = selectPaymentProvider(paymentMethod, amountBrl);
  if (paymentMethod === "CREDIT_CARD") {
    return "Processado via Asaas (Cartão de Crédito)";
  }
  if (paymentMethod === "BOLETO") {
    return "Processado via Asaas (Boleto Bancário)";
  }
  if (provider === "STRIPE") {
    return "Processado via Stripe (Pix até R$ 160,00)";
  }
  return "Processado via Asaas (Pix acima de R$ 160,00)";
}
