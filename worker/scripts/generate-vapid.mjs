#!/usr/bin/env node
/**
 * Génère une paire de clés VAPID P-256 (clé publique 65 octets + clé privée 32 octets, base64url)
 * sans aucune dépendance externe (Node 20+ WebCrypto).
 */

import { base64UrlDecode, base64UrlEncode } from "../src/webpush.js";

const keyPair = await crypto.subtle.generateKey(
  { name: "ECDSA", namedCurve: "P-256" },
  true,
  ["sign", "verify"]
);

const jwk = await crypto.subtle.exportKey("jwk", keyPair.privateKey);
const rawPublic = new Uint8Array(await crypto.subtle.exportKey("raw", keyPair.publicKey));
const publicKey = base64UrlEncode(rawPublic);
const privateKey = jwk.d;

// Sanity check lengths
if (base64UrlDecode(publicKey).length !== 65 || base64UrlDecode(privateKey).length !== 32) {
  throw new Error("Longueur de clé VAPID inattendue.");
}

console.log("\n=== Clés VAPID générées pour KléberMeal ===\n");
console.log("VAPID_PUBLIC_KEY  =", publicKey);
console.log("VAPID_PRIVATE_KEY =", privateKey);
console.log("\nCommandes à lancer dans le dossier worker/ :");
console.log("  npx wrangler secret put VAPID_PUBLIC_KEY");
console.log("  npx wrangler secret put VAPID_PRIVATE_KEY");
console.log("  npx wrangler secret put VAPID_SUBJECT   # ex: mailto:vous@exemple.fr\n");
