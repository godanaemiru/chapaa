import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { buildCases } from "./contract/cases.js";
import { Harness } from "./contract/harness.js";
import { diffShape, type Fixture } from "./contract/shape.js";

const dir = join(import.meta.dirname, "..", "contracts");

function loadFixtures(): Fixture[] {
  const byId = new Map<string, Fixture>();
  for (const file of ["daraja.json", "momo.json"]) {
    for (const fx of JSON.parse(readFileSync(join(dir, file), "utf8")) as Fixture[]) byId.set(fx.id, fx);
  }
  const recorded = join(dir, "recorded");
  if (existsSync(recorded)) {
    for (const file of readdirSync(recorded).filter((f) => f.endsWith(".json"))) {
      const fx = JSON.parse(readFileSync(join(recorded, file), "utf8")) as Fixture;
      byId.set(fx.id, { ...byId.get(fx.id), ...fx });
    }
  }
  return [...byId.values()];
}

const fixtures = loadFixtures();
const harness = new Harness();
const cases = buildCases(harness);

beforeAll(() => harness.start());
afterAll(() => harness.stop());

describe("contracts", () => {
  it("every fixture has a driver and every driver has a fixture", () => {
    const fixtureIds = fixtures.map((f) => f.id).sort();
    expect(Object.keys(cases).sort()).toEqual(fixtureIds);
  });

  for (const fx of fixtures) {
    it(`${fx.id} [${fx.source}]`, async () => {
      const reply = await cases[fx.id]!();
      const errors = diffShape(fx, reply.body);
      if (fx.status !== undefined && reply.status !== fx.status) {
        errors.unshift(`HTTP status: expected ${fx.status}, got ${reply.status}`);
      }
      expect(errors, JSON.stringify(reply.body, null, 2)).toEqual([]);
    });
  }

  afterAll(() => {
    const counts: Record<string, number> = {};
    for (const fx of fixtures) counts[fx.source] = (counts[fx.source] ?? 0) + 1;
    console.log("contract provenance:", counts);
  });
});
