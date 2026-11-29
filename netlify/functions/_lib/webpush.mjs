// Web Push with no outside software: VAPID signing (RFC 8292) + aes128gcm encryption (RFC 8291), using Node's built-in crypto only.
import crypto from 'node:crypto';

const enc = (buf) => Buffer.from(buf).toString('base64url');

export function vapidAuthHeader(endpoint, subject, publicKey, privateKey, nowMs = Date.now()) {
  const aud = new URL(endpoint).origin;
  const header = enc(JSON.stringify({ typ: 'JWT', alg: 'ES256' }));
  const payload = enc(JSON.stringify({ aud, exp: Math.floor(nowMs / 1000) + 12 * 3600, sub: subject }));
  const pub = Buffer.from(publicKey, 'base64url');                     // 0x04 || x(32) || y(32)
  const key = crypto.createPrivateKey({ key: { kty: 'EC', crv: 'P-256', x: enc(pub.subarray(1, 33)), y: enc(pub.subarray(33, 65)), d: privateKey }, format: 'jwk' });
  const unsigned = header + '.' + payload;
  const sig = crypto.sign('sha256', Buffer.from(unsigned), { key, dsaEncoding: 'ieee-p1363' });
  return 'vapid t=' + unsigned + '.' + enc(sig) + ', k=' + publicKey;
}

export function encryptPayload(plaintext, p256dh, auth) {
  const uaPublic = Buffer.from(p256dh, 'base64url');
  const authSecret = Buffer.from(auth, 'base64url');
  const ecdh = crypto.createECDH('prime256v1');
  ecdh.generateKeys();
  const asPublic = ecdh.getPublicKey();
  const shared = ecdh.computeSecret(uaPublic);
  const keyInfo = Buffer.concat([Buffer.from('WebPush: info\0'), uaPublic, asPublic]);
  const ikm = Buffer.from(crypto.hkdfSync('sha256', shared, authSecret, keyInfo, 32));
  const salt = crypto.randomBytes(16);
  const cek = Buffer.from(crypto.hkdfSync('sha256', ikm, salt, Buffer.from('Content-Encoding: aes128gcm\0'), 16));
  const nonce = Buffer.from(crypto.hkdfSync('sha256', ikm, salt, Buffer.from('Content-Encoding: nonce\0'), 12));
  const data = Buffer.concat([Buffer.from(plaintext), Buffer.from([2])]);        // 0x02 marks the last (only) record
  const cipher = crypto.createCipheriv('aes-128-gcm', cek, nonce);
  const ct = Buffer.concat([cipher.update(data), cipher.final(), cipher.getAuthTag()]);
  const rs = Buffer.alloc(4); rs.writeUInt32BE(4096);
  return Buffer.concat([salt, rs, Buffer.from([asPublic.length]), asPublic, ct]);
}

// returns { ok, status, gone }  (gone = the phone has unsubscribed or the subscription expired: delete it)
export async function sendWebPush(sub, payloadObj, { vapidPublic, vapidPrivate, subject, ttl = 3600, urgency = 'high', fetchImpl = fetch, nowMs } = {}) {
  const body = encryptPayload(JSON.stringify(payloadObj), sub.p256dh, sub.auth);
  const res = await fetchImpl(sub.endpoint, {
    method: 'POST',
    headers: {
      Authorization: vapidAuthHeader(sub.endpoint, subject, vapidPublic, vapidPrivate, nowMs),
      'Content-Encoding': 'aes128gcm',
      'Content-Type': 'application/octet-stream',
      TTL: String(ttl),
      Urgency: urgency,
    },
    body,
  });
  return { ok: res.status >= 200 && res.status < 300, status: res.status, gone: res.status === 404 || res.status === 410 };
}
