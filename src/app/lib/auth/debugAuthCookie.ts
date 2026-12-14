import { createHmac, timingSafeEqual } from 'node:crypto';
import { DEBUG_AUTH_COOKIE_NAME } from '../constants/cookies';

export { DEBUG_AUTH_COOKIE_NAME };

export const DEBUG_AUTH_COOKIE_MAX_AGE_SECONDS = 10 * 60;

function computeSignature(expSec: number, secret: string): string {
  return createHmac('sha256', secret).update(`debug-auth:${expSec}`).digest('hex');
}

/** 签发带过期时间的 HMAC Cookie 值（`<expSec>.<hmacHex>`）。 */
export function signDebugAuthCookie(secret: string, nowMs: number = Date.now()): string {
  const expSec = Math.floor(nowMs / 1000) + DEBUG_AUTH_COOKIE_MAX_AGE_SECONDS;
  return `${expSec}.${computeSignature(expSec, secret)}`;
}

/** 校验签名 Cookie：签名有效且未过期时返回 true。 */
export function verifyDebugAuthCookie(
  value: string | undefined,
  secret: string,
  nowMs: number = Date.now(),
): boolean {
  if (!value || !secret) return false;
  const dotIdx = value.indexOf('.');
  if (dotIdx <= 0) return false;

  const expStr = value.slice(0, dotIdx);
  const sigHex = value.slice(dotIdx + 1);
  if (!/^\d+$/.test(expStr) || !/^[0-9a-f]{64}$/i.test(sigHex)) return false;

  const expSec = Number(expStr);
  const nowSec = Math.floor(nowMs / 1000);
  if (!Number.isSafeInteger(expSec) || expSec <= nowSec) return false;

  const expected = Buffer.from(computeSignature(expSec, secret), 'hex');
  const provided = Buffer.from(sigHex, 'hex');
  if (expected.length !== provided.length) return false;
  return timingSafeEqual(expected, provided);
}
