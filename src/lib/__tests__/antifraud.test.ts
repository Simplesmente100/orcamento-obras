import { describe, expect, it } from "vitest";
import {
  computeDeviceFingerprint,
  detectCardBrand,
  formatBrazilPhone,
  formatCardExpiry,
  formatCardNumber,
  formatCpf,
  getGatewayRoutingLabel,
  isKnownTestCard,
  isLuhnValid,
  isValidBrazilPhone,
  isValidCpf,
  parseCardExpiry,
  selectPaymentProvider,
  validateReliableEmail,
} from "../antifraud";

describe("Antifraude de Cadastro & Roteamento de Gateway", () => {
  it("valida e formata CPF corretamente", () => {
    expect(formatCpf("52998224725")).toBe("529.982.247-25");
    expect(isValidCpf("529.982.247-25")).toBe(true);
    expect(isValidCpf("111.111.111-11")).toBe(false);
    expect(isValidCpf("123.456.789-00")).toBe(false);
  });

  it("valida e formata telefone brasileiro", () => {
    expect(formatBrazilPhone("85999887766")).toBe("(85) 99988-7766");
    expect(isValidBrazilPhone("(85) 99988-7766")).toBe(true);
    expect(isValidBrazilPhone("+5585999887766")).toBe(true);
    expect(isValidBrazilPhone("(00) 99988-7766")).toBe(false);
    expect(isValidBrazilPhone("(85) 99999-9999")).toBe(false);
  });

  it("bloqueia e-mails temporários e subdomínios falsos de provedores públicos", () => {
    expect(validateReliableEmail("eng@gmail.com").ok).toBe(true);
    expect(validateReliableEmail("orcamento@construtora-ce.com.br").ok).toBe(true);
    expect(validateReliableEmail("teste@mailinator.com").ok).toBe(false);
    expect(validateReliableEmail("temp@10minutemail.com").ok).toBe(false);
    expect(validateReliableEmail("user@yopmail.com").ok).toBe(false);
    expect(validateReliableEmail("joao@x.gmail.com").ok).toBe(false);
    expect(validateReliableEmail("alguem@site.tk").ok).toBe(false);
  });

  it("detecta bandeira, Luhn e bloqueia cartões de teste/geradores", () => {
    expect(detectCardBrand("4539 8214 9372 8415")).toBe("visa");
    expect(detectCardBrand("5425 8314 9372 8415")).toBe("mastercard");
    expect(formatCardNumber("4539821493728415")).toBe("4539 8214 9372 8415");
    expect(formatCardExpiry("1230")).toBe("12/30");
    expect(parseCardExpiry("12/30")).toEqual({ month: 12, year: 2030 });

    expect(isKnownTestCard("4242 4242 4242 4242")).toBe(true);
    expect(isKnownTestCard("4111 1111 1111 1111")).toBe(true);
    expect(isKnownTestCard("5555 5555 5555 4444")).toBe(true);
    expect(isLuhnValid("4242424242424242")).toBe(true);
    expect(isLuhnValid("4242424242424241")).toBe(false);
    expect(computeDeviceFingerprint()).toMatch(/^dfp_/);
  });

  it("roteia corretamente Cartão -> Asaas, Pix <= R$ 160 -> Stripe, Pix > R$ 160 -> Asaas, Boleto -> Asaas", () => {
    expect(selectPaymentProvider("CREDIT_CARD", 149)).toBe("ASAAS");
    expect(selectPaymentProvider("CREDIT_CARD", 1490)).toBe("ASAAS");
    expect(selectPaymentProvider("PIX", 159.9)).toBe("STRIPE");
    expect(selectPaymentProvider("PIX", 160)).toBe("STRIPE");
    expect(selectPaymentProvider("PIX", 160.01)).toBe("ASAAS");
    expect(selectPaymentProvider("PIX", 399)).toBe("ASAAS");
    expect(selectPaymentProvider("BOLETO", 149)).toBe("ASAAS");
    expect(getGatewayRoutingLabel("PIX", 149)).toContain("Stripe");
    expect(getGatewayRoutingLabel("PIX", 1490)).toContain("Asaas");
    expect(getGatewayRoutingLabel("CREDIT_CARD", 149)).toContain("Asaas");
  });
});
