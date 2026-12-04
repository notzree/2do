import { createHash, createHmac, timingSafeEqual } from "node:crypto";

export function constantTimeEqual(a: string, b: string): boolean {
  const ha = createHash("sha256").update(a).digest();
  const hb = createHash("sha256").update(b).digest();
  return timingSafeEqual(ha, hb);
}

export function hmacHex(secret: string, message: string, length = 32): string {
  return createHmac("sha256", secret).update(message).digest("hex").slice(0, length);
}
