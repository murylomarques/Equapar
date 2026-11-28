import { afterEach, describe, expect, it, vi } from "vitest";
import { enderecoOficial } from "./proxy";

afterEach(() => vi.unstubAllEnvs());

describe("endereço provisório sslip.io", () => {
  it("manda para o domínio oficial", () => {
    vi.stubEnv("APP_URL", "https://equapar.com.br");
    expect(enderecoOficial("52-67-1-97.sslip.io")).toBe("https://equapar.com.br");
    expect(enderecoOficial("52-67-1-97.SSLIP.IO:443")).toBe("https://equapar.com.br");
  });
  it("não mexe no domínio oficial, em localhost nem quando o APP_URL ainda é o sslip.io", () => {
    vi.stubEnv("APP_URL", "https://equapar.com.br");
    expect(enderecoOficial("equapar.com.br")).toBeNull();
    expect(enderecoOficial("localhost:3000")).toBeNull();
    expect(enderecoOficial(null)).toBeNull();
    vi.stubEnv("APP_URL", "https://52-67-1-97.sslip.io");
    expect(enderecoOficial("52-67-1-97.sslip.io")).toBeNull();
  });
});
