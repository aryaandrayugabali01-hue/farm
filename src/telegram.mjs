const encoder = new TextEncoder();

function toHex(buffer) {
  return [...new Uint8Array(buffer)].map((byte) => byte.toString(16).padStart(2, '0')).join('');
}

function fromBase64Url(value) {
  const padded = value.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - value.length % 4) % 4);
  return Uint8Array.from(atob(padded), (char) => char.charCodeAt(0));
}

function toBase64Url(bytes) {
  let binary = '';
  for (const byte of new Uint8Array(bytes)) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

async function hmacSha256(keyBytes, data) {
  const key = await crypto.subtle.importKey('raw', keyBytes, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return crypto.subtle.sign('HMAC', key, encoder.encode(data));
}

function safeEqualHex(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || a.length !== b.length) return false;
  let mismatch = 0;
  for (let i = 0; i < a.length; i += 1) mismatch |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return mismatch === 0;
}

export async function validateTelegramInitData(initData, botToken, nowSeconds = Math.floor(Date.now() / 1000)) {
  if (!initData || !botToken) throw new Error('Telegram authentication is not configured.');
  if (initData.length > 16_384) throw new Error('Telegram initData is too large.');
  const params = new URLSearchParams(initData);
  const hash = params.get('hash');
  const authDate = Number(params.get('auth_date'));
  if (!hash || !Number.isInteger(authDate)) throw new Error('Telegram initData is incomplete.');
  if (authDate > nowSeconds + 60 || nowSeconds - authDate > 3_600) throw new Error('Telegram initData has expired.');

  const dataCheck = [...params.entries()]
    .filter(([key]) => key !== 'hash')
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([key, value]) => `${key}=${value}`)
    .join('\n');
  const secret = await hmacSha256(encoder.encode('WebAppData'), botToken);
  const expected = toHex(await hmacSha256(new Uint8Array(secret), dataCheck));
  if (!safeEqualHex(expected, hash.toLowerCase())) throw new Error('Telegram initData signature is invalid.');
  const userRaw = params.get('user');
  if (!userRaw) throw new Error('Telegram user data is missing.');
  let user;
  try { user = JSON.parse(userRaw); } catch { throw new Error('Telegram user data is malformed.'); }
  if (!user || !Number.isSafeInteger(Number(user.id)) || Number(user.id) <= 0) throw new Error('Telegram user id is invalid.');
  return {
    id: String(user.id),
    first_name: String(user.first_name || 'Petani').slice(0, 64),
    last_name: String(user.last_name || '').slice(0, 64),
    username: typeof user.username === 'string' ? user.username.slice(0, 64) : null,
    photo_url: typeof user.photo_url === 'string' && /^https:\/\//.test(user.photo_url) ? user.photo_url.slice(0, 2048) : null,
    language_code: typeof user.language_code === 'string' ? user.language_code.slice(0, 8) : 'id',
  };
}

export async function createSession(user, secret, nowSeconds = Math.floor(Date.now() / 1000)) {
  if (!secret || secret.length < 32) throw new Error('SESSION_SECRET must contain at least 32 characters.');
  const header = toBase64Url(encoder.encode(JSON.stringify({ alg: 'HS256', typ: 'JWT' })));
  const payload = toBase64Url(encoder.encode(JSON.stringify({
    sub: user.internalId,
    tid: String(user.telegramId),
    role: user.role || 'PLAYER',
    iat: nowSeconds,
    exp: nowSeconds + 43_200,
  })));
  const signed = `${header}.${payload}`;
  const sig = toBase64Url(await hmacSha256(encoder.encode(secret), signed));
  return `${signed}.${sig}`;
}

export async function verifySession(token, secret, nowSeconds = Math.floor(Date.now() / 1000)) {
  if (!token || !secret || token.length > 4096) throw new Error('Session is invalid.');
  const parts = token.split('.');
  if (parts.length !== 3) throw new Error('Session is invalid.');
  const signed = `${parts[0]}.${parts[1]}`;
  const expected = toBase64Url(await hmacSha256(encoder.encode(secret), signed));
  if (!safeEqualHex(expected, parts[2])) throw new Error('Session signature is invalid.');
  let payload;
  try { payload = JSON.parse(new TextDecoder().decode(fromBase64Url(parts[1]))); } catch { throw new Error('Session payload is invalid.'); }
  if (!payload.sub || !payload.tid || !Number.isInteger(payload.exp) || payload.exp <= nowSeconds || payload.iat > nowSeconds + 60) {
    throw new Error('Session has expired.');
  }
  return payload;
}

export async function telegramBotCall(botToken, method, payload) {
  if (!botToken) throw new Error('TELEGRAM_BOT_TOKEN is not configured.');
  const response = await fetch(`https://api.telegram.org/bot${botToken}/${method}`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(payload),
  });
  const body = await response.json().catch(() => ({}));
  if (!response.ok || body.ok !== true) throw new Error(`Telegram ${method} failed: ${body.description || response.status}`);
  return body.result;
}

export function verifyWebhookSecret(received, expected) {
  return typeof received === 'string' && typeof expected === 'string' && safeEqualHex(received, expected);
}