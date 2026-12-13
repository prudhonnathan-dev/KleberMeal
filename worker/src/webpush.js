/**
 * Pure WebCrypto RFC 8291 (aes128gcm) + RFC 8292 (VAPID ES256) Web Push implementation.
 * Zero external dependencies — runs natively on Cloudflare Workers and Node 22+.
 */

const textEncoder = new TextEncoder();

export function base64UrlEncode(bytes) {
  const arr = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  let binary = "";
  for (let i = 0; i < arr.length; i++) {
    binary += String.fromCharCode(arr[i]);
  }
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

export function base64UrlDecode(str) {
  const padded = str.replace(/-/g, "+").replace(/_/g, "/") + "=".repeat((4 - (str.length % 4)) % 4);
  const binary = atob(padded);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    out[i] = binary.charCodeAt(i);
  }
  return out;
}

function concatBytes(...arrays) {
  const total = arrays.reduce((sum, a) => sum + a.length, 0);
  const out = new Uint8Array(total);
  let offset = 0;
  for (const arr of arrays) {
    out.set(arr, offset);
    offset += arr.length;
  }
  return out;
}

async function hkdfExpand(prkBytes, infoBytes, length) {
  const key = await crypto.subtle.importKey(
    "raw",
    prkBytes,
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"]
  );
  // Single block (length <= 32): HMAC(PRK, info || 0x01)
  const blockInput = concatBytes(infoBytes, new Uint8Array([1]));
  const mac = new Uint8Array(await crypto.subtle.sign("HMAC", key, blockInput));
  return mac.slice(0, length);
}

async function hkdfExtract(saltBytes, ikmBytes) {
  const key = await crypto.subtle.importKey(
    "raw",
    saltBytes,
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"]
  );
  return new Uint8Array(await crypto.subtle.sign("HMAC", key, ikmBytes));
}

/**
 * Imports a VAPID private key (raw 32-byte base64url) + public key (65-byte uncompressed 0x04||X||Y base64url)
 * as a WebCrypto ECDSA P-256 private CryptoKey via JWK.
 */
async function importVapidPrivateKey(vapidPublicKeyB64, vapidPrivateKeyB64) {
  const pubBytes = base64UrlDecode(vapidPublicKeyB64);
  if (pubBytes.length !== 65 || pubBytes[0] !== 0x04) {
    throw new Error("VAPID public key must be an uncompressed 65-byte P-256 point.");
  }
  const x = base64UrlEncode(pubBytes.slice(1, 33));
  const y = base64UrlEncode(pubBytes.slice(33, 65));
  const jwk = {
    kty: "EC",
    crv: "P-256",
    x,
    y,
    d: vapidPrivateKeyB64,
    ext: false,
  };
  return crypto.subtle.importKey(
    "jwk",
    jwk,
    { name: "ECDSA", namedCurve: "P-256" },
    false,
    ["sign"]
  );
}

/**
 * Builds the RFC 8292 VAPID Authorization header ("vapid t=<jwt>, k=<pub>").
 */
export async function buildVapidAuthHeader({
  endpoint,
  subject,
  vapidPublicKey,
  vapidPrivateKey,
  ttlSeconds = 12 * 3600,
}) {
  const origin = new URL(endpoint).origin;
  const exp = Math.floor(Date.now() / 1000) + Math.min(ttlSeconds, 24 * 3600);

  const headerB64 = base64UrlEncode(
    textEncoder.encode(JSON.stringify({ typ: "JWT", alg: "ES256" }))
  );
  const payloadB64 = base64UrlEncode(
    textEncoder.encode(JSON.stringify({ aud: origin, exp, sub: subject }))
  );
  const signingInput = `${headerB64}.${payloadB64}`;

  const privateKey = await importVapidPrivateKey(vapidPublicKey, vapidPrivateKey);
  const rawSig = new Uint8Array(
    await crypto.subtle.sign(
      { name: "ECDSA", hash: "SHA-256" },
      privateKey,
      textEncoder.encode(signingInput)
    )
  );
  // WebCrypto ECDSA produces IEEE P1363 raw (r || s) 64-byte signature, exactly what JWS ES256 requires.
  const jwt = `${signingInput}.${base64UrlEncode(rawSig)}`;
  return `vapid t=${jwt}, k=${vapidPublicKey}`;
}

/**
 * Encrypts a UTF-8 payload according to RFC 8291 (aes128gcm content coding for Web Push).
 */
export async function encryptWebPushPayload(subscription, payloadString) {
  const uaPublicBytes = base64UrlDecode(subscription.keys.p256dh);
  const authSecret = base64UrlDecode(subscription.keys.auth);

  if (uaPublicBytes.length !== 65 || uaPublicBytes[0] !== 0x04) {
    throw new Error("Invalid subscription p256dh public key.");
  }

  // Generate ephemeral application-server P-256 keypair
  const asKeyPair = await crypto.subtle.generateKey(
    { name: "ECDH", namedCurve: "P-256" },
    true,
    ["deriveBits"]
  );
  const asPublicBytes = new Uint8Array(
    await crypto.subtle.exportKey("raw", asKeyPair.publicKey)
  );

  // Import user agent public key and derive ECDH shared secret
  const uaPublicKey = await crypto.subtle.importKey(
    "raw",
    uaPublicBytes,
    { name: "ECDH", namedCurve: "P-256" },
    false,
    []
  );
  const ecdhSecret = new Uint8Array(
    await crypto.subtle.deriveBits(
      { name: "ECDH", public: uaPublicKey },
      asKeyPair.privateKey,
      256
    )
  );

  // RFC 8291 Section 3.3: IKM = HKDF(salt=auth_secret, ikm=ecdh_secret, info="WebPush: info\0" || ua_pub || as_pub, L=32)
  const prkKey = await hkdfExtract(authSecret, ecdhSecret);
  const keyInfo = concatBytes(
    textEncoder.encode("WebPush: info\0"),
    uaPublicBytes,
    asPublicBytes
  );
  const ikm = await hkdfExpand(prkKey, keyInfo, 32);

  // RFC 8188 aes128gcm content encryption with random 16-byte salt
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const prk = await hkdfExtract(salt, ikm);
  const cek = await hkdfExpand(prk, textEncoder.encode("Content-Encoding: aes128gcm\0"), 16);
  const nonce = await hkdfExpand(prk, textEncoder.encode("Content-Encoding: nonce\0"), 12);

  // Plaintext + final record delimiter 0x02 (RFC 8188 Section 2)
  const plaintext = concatBytes(textEncoder.encode(payloadString), new Uint8Array([2]));

  const aesKey = await crypto.subtle.importKey(
    "raw",
    cek,
    { name: "AES-GCM" },
    false,
    ["encrypt"]
  );
  const ciphertext = new Uint8Array(
    await crypto.subtle.encrypt({ name: "AES-GCM", iv: nonce }, aesKey, plaintext)
  );

  // RFC 8188 header: salt(16) || rs(4, big-endian uint32=4096) || idlen(1=65) || keyid(65=asPublicBytes)
  const rsBytes = new Uint8Array(4);
  new DataView(rsBytes.buffer).setUint32(0, 4096, false);
  const header = concatBytes(salt, rsBytes, new Uint8Array([asPublicBytes.length]), asPublicBytes);

  return concatBytes(header, ciphertext);
}

/**
 * Sends a single encrypted Web Push notification to a PushSubscription endpoint.
 */
export async function sendWebPush({
  subscription,
  payload,
  vapidPublicKey,
  vapidPrivateKey,
  subject,
  ttl = 3600,
  urgency = "normal",
}) {
  const body = await encryptWebPushPayload(subscription, JSON.stringify(payload));
  const authHeader = await buildVapidAuthHeader({
    endpoint: subscription.endpoint,
    subject,
    vapidPublicKey,
    vapidPrivateKey,
  });

  const response = await fetch(subscription.endpoint, {
    method: "POST",
    headers: {
      Authorization: authHeader,
      "Content-Type": "application/octet-stream",
      "Content-Encoding": "aes128gcm",
      TTL: String(ttl),
      Urgency: urgency,
    },
    body,
  });

  return {
    ok: response.ok,
    status: response.status,
    expired: response.status === 404 || response.status === 410,
  };
}
