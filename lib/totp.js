import { randomBytes } from 'node:crypto';
import { TOTP, Secret } from 'otpauth';
import QRCode from 'qrcode';
import { sha256Hex } from './crypto.js';

const ISSUER = 'Penta Gallery';
const ALGORITHM = 'SHA1';
const DIGITS = 6;
const PERIOD = 30;

export function createTotp(username) {
  const secret = new Secret({ size: 20 });
  const totp = new TOTP({
    issuer: ISSUER,
    label: username,
    algorithm: ALGORITHM,
    digits: DIGITS,
    period: PERIOD,
    secret,
  });
  return { secret: secret.base32, otpauthUrl: totp.toString() };
}

export async function createQrDataUrl(otpauthUrl) {
  return QRCode.toDataURL(otpauthUrl, { width: 240, margin: 1, errorCorrectionLevel: 'M' });
}

export function currentTotpCounter(timestamp = Date.now()) {
  return TOTP.counter({ period: PERIOD, timestamp });
}

export function verifyTotp(secret, token, afterCounter = null) {
  if (!secret) return { valid: false, counter: null };
  const normalized = String(token || '').replace(/\s+/g, '');
  if (!/^\d{6}$/.test(normalized)) return { valid: false, counter: null };
  const delta = TOTP.validate({
    token: normalized,
    secret: Secret.fromBase32(secret),
    algorithm: ALGORITHM,
    digits: DIGITS,
    period: PERIOD,
    window: 1,
    afterCounter: afterCounter ?? null,
  });
  if (delta === null) return { valid: false, counter: null };
  return { valid: true, counter: currentTotpCounter() + delta };
}

export function generateRecoveryCodes(count = 8) {
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  const codes = [];
  for (let i = 0; i < count; i++) {
    const bytes = randomBytes(10);
    let raw = '';
    for (let j = 0; j < 10; j++) raw += alphabet[bytes[j] % alphabet.length];
    codes.push(`${raw.slice(0, 5)}-${raw.slice(5)}`);
  }
  return codes;
}

export async function hashRecoveryCodes(codes) {
  return Promise.all(
    codes.map(async (code) => ({
      code,
      hash: await sha256Hex(code.toUpperCase().replace(/[^A-Z0-9]/g, '')),
    }))
  );
}
