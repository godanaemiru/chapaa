import { describe, expect, it } from "vitest";
import { diffShape, type Fixture } from "./contract/shape.js";

const fx = (body: unknown, extra: Partial<Fixture> = {}): Fixture => ({ id: "t", source: "unverified", body, ...extra });

describe("diffShape", () => {
  it("accepts a matching shape with different values", () => {
    expect(diffShape(fx({ a: "x", b: { c: 1 } }), { a: "other", b: { c: 99 } })).toEqual([]);
  });

  it("reports missing keys, extra keys and wrong types", () => {
    const errors = diffShape(fx({ a: "x", b: 1 }), { a: 5, extra: true });
    expect(errors).toEqual(expect.arrayContaining(["a: expected string, got number", "b: missing", "extra: not in the contract"]));
  });

  it("lets optional keys be absent and type overrides allow alternatives", () => {
    expect(diffShape(fx({ a: "x", b: 1 }, { optional: ["b"] }), { a: "y" })).toEqual([]);
    expect(diffShape(fx({ n: 1 }, { types: { n: ["number", "string"] } }), { n: "1" })).toEqual([]);
  });

  it("matches Key/Name arrays by key, not by position", () => {
    const fixture = fx({ list: [{ Key: "A", Value: 1 }, { Key: "B", Value: "s" }] });
    expect(diffShape(fixture, { list: [{ Key: "B", Value: "t" }, { Key: "A", Value: 2 }] })).toEqual([]);
    const errors = diffShape(fixture, { list: [{ Key: "A", Value: "wrong" }, { Key: "C", Value: 1 }] });
    expect(errors).toEqual(expect.arrayContaining(["list[A].Value: expected number, got string", "list[B]: missing", "list[C]: not in the contract"]));
  });

  it("checks every element of a plain array against the first fixture element", () => {
    expect(diffShape(fx({ xs: [{ n: 1 }] }), { xs: [{ n: 2 }, { n: 3 }] })).toEqual([]);
    expect(diffShape(fx({ xs: [{ n: 1 }] }), { xs: [{ n: "no" }] })).toEqual(["xs[].n: expected number, got string"]);
  });

  it("enforces exact values and empty bodies", () => {
    expect(diffShape(fx({ code: "0" }, { exact: { code: "0" } }), { code: "1" })).toEqual(['code: expected "0", got "1"']);
    expect(diffShape(fx(null), "")).toEqual([]);
    expect(diffShape(fx(null), { a: 1 })).toEqual(["(root): expected an empty body"]);
  });
});
