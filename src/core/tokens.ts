export class TokenBook {
  private expiry = new Map<string, number>();

  constructor(private ttlMs: () => number) {}

  issue(token: string): void {
    this.expiry.set(token, Date.now() + this.ttlMs());
  }

  isValid(token: string | undefined): boolean {
    if (!token) return false;
    const at = this.expiry.get(token);
    return at !== undefined && at > Date.now();
  }
}

export function bearer(authorization: string | undefined): string | undefined {
  return authorization?.startsWith("Bearer ") ? authorization.slice(7) : undefined;
}

export function basicCredentials(authorization: string | undefined): { user: string; secret: string } | undefined {
  if (!authorization?.startsWith("Basic ")) return undefined;
  const decoded = Buffer.from(authorization.slice(6), "base64").toString("utf8");
  const i = decoded.indexOf(":");
  if (i < 0) return undefined;
  return { user: decoded.slice(0, i), secret: decoded.slice(i + 1) };
}
