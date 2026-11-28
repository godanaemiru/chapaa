export interface Fixture {
  id: string;
  source: "sandbox" | "docs-mirror" | "unverified";
  status?: number;
  body: unknown;
  exact?: Record<string, unknown>;
  optional?: string[];
  types?: Record<string, string[]>;
}

const typeOf = (v: unknown): string => (v === null ? "null" : Array.isArray(v) ? "array" : typeof v);

const keyField = (arr: unknown[]): "Key" | "Name" | undefined => {
  if (arr.length === 0 || !arr.every((i) => i && typeof i === "object" && !Array.isArray(i))) return undefined;
  for (const field of ["Key", "Name"] as const) {
    if (arr.every((i) => field in (i as object))) return field;
  }
  return undefined;
};

function getPath(obj: unknown, path: string): unknown {
  return path.split(".").reduce<unknown>((cur, key) => (cur as Record<string, unknown> | undefined)?.[key], obj);
}

/** Compares the structure (keys and JSON types) of `actual` against the fixture; values are ignored except `exact`. */
export function diffShape(fx: Fixture, actual: unknown): string[] {
  const errors: string[] = [];
  const optional = new Set(fx.optional ?? []);

  const walk = (expected: unknown, got: unknown, path: string) => {
    const label = path || "(root)";

    if (Array.isArray(expected)) {
      if (!Array.isArray(got)) return void errors.push(`${label}: expected array, got ${typeOf(got)}`);
      const field = keyField(expected);
      if (field) {
        const byId = new Map<string, unknown>();
        for (const item of got) if (item && typeof item === "object") byId.set(String((item as Record<string, unknown>)[field]), item);
        for (const want of expected as Record<string, unknown>[]) {
          const id = String(want[field]);
          const at = `${path}[${id}]`;
          if (!byId.has(id)) {
            if (!optional.has(at)) errors.push(`${at}: missing`);
            continue;
          }
          walk(want, byId.get(id), at);
          byId.delete(id);
        }
        for (const id of byId.keys()) errors.push(`${path}[${id}]: not in the contract`);
      } else if (expected.length > 0) {
        got.forEach((item) => walk(expected[0], item, `${path}[]`));
      }
      return;
    }

    if (expected && typeof expected === "object") {
      if (!got || typeof got !== "object" || Array.isArray(got)) {
        return void errors.push(`${label}: expected object, got ${typeOf(got)}`);
      }
      const want = expected as Record<string, unknown>;
      const have = got as Record<string, unknown>;
      for (const key of Object.keys(want)) {
        const at = path ? `${path}.${key}` : key;
        if (!(key in have)) {
          if (!optional.has(at)) errors.push(`${at}: missing`);
          continue;
        }
        walk(want[key], have[key], at);
      }
      for (const key of Object.keys(have)) {
        if (!(key in want)) errors.push(`${path ? `${path}.${key}` : key}: not in the contract`);
      }
      return;
    }

    const allowed = fx.types?.[path] ?? [typeOf(expected)];
    if (!allowed.includes(typeOf(got))) errors.push(`${label}: expected ${allowed.join("|")}, got ${typeOf(got)}`);
  };

  if (fx.body === null) {
    if (actual !== null && actual !== undefined && actual !== "") errors.push("(root): expected an empty body");
  } else {
    walk(fx.body, actual, "");
  }

  for (const [path, value] of Object.entries(fx.exact ?? {})) {
    const got = getPath(actual, path);
    if (got !== value) errors.push(`${path}: expected ${JSON.stringify(value)}, got ${JSON.stringify(got)}`);
  }
  return errors;
}
