import { describe, expect, it } from "vitest";
import { erroNumeroBr, lerNumeroBr } from "./numero-br";

const n = (v: string) => {
  const r = lerNumeroBr(v);
  return r && "n" in r ? r.n : r;
};

describe("regra única de número (lerNumeroBr)", () => {
  it("1800.00 é 1800, nunca 180000", () => {
    expect(n("1800.00")).toBe(1800);
    expect(n("1800.5")).toBe(1800.5); // valor salvo relido no formulário: não vira 18005
    expect(n("R$ 1800.00")).toBe(1800);
  });
  it("padrão brasileiro com ponto de milhar e vírgula decimal", () => {
    expect(n("1.800,00")).toBe(1800);
    expect(n("1.234.567,89")).toBe(1234567.89);
    expect(n("1800,00")).toBe(1800);
    expect(n("8,3333%")).toBe(8.3333);
    expect(n("-12,5")).toBe(-12.5);
    expect(n("0")).toBe(0);
  });
  it("não adivinha o ambíguo", () => {
    for (const v of ["1.800", "1,800", "1.800.000", "1,800.00"]) {
      const r = lerNumeroBr(v);
      expect(r && "ambiguo" in r, v).toBe(true);
    }
  });
  it("recusa o que não é número", () => {
    for (const v of ["", "-", "abc", "1.80,0", "1,2,3", "18.00,00", "mil"]) expect(lerNumeroBr(v), v).toBeNull();
  });
  it("conta as casas decimais e marca percentual", () => {
    expect(lerNumeroBr("8,3333%")).toMatchObject({ casas: 4, pct: true, texto: "8.3333" });
    expect(lerNumeroBr("1800")).toMatchObject({ casas: 0, pct: false });
    expect(lerNumeroBr("8,333%")).toMatchObject({ n: 8.333, casas: 3 }); // percentual não tem milhar
  });
  it("mensagem de erro para o campo", () => {
    expect(erroNumeroBr(lerNumeroBr("1800.00"))).toBeNull();
    expect(erroNumeroBr(lerNumeroBr("1.800"))).toMatch(/milhar/);
    expect(erroNumeroBr(null)).toMatch(/Digite um número/);
  });
});
