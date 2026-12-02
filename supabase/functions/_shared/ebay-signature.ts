// Vérification de la signature des notifications eBay (en-tête `x-ebay-signature`).
//
// eBay signe chaque notification avec une clé privée ; la clé publique se récupère
// par l'API Notification avec un jeton d'application. Sans cette vérification,
// n'importe qui connaissant l'adresse de la fonction peut envoyer une fausse
// notification. Référence :
// https://developer.ebay.com/develop/guides-v2/marketplace-user-account-deletion/marketplace-user-account-deletion
//
//   en-tête  = base64( JSON { alg, kid, signature, digest } )
//   clé      = GET /commerce/notification/v1/public_key/{kid}  → { key (PEM), algorithm, digest }
//   contrôle = ECDSA( condensat du corps reçu, signature DER en base64, clé publique )
//
// Secrets utilisés : EBAY_CLIENT_ID et EBAY_CLIENT_SECRET (les mêmes que pour publier).
// La vérification est faite en JavaScript pur (bibliothèque `@noble/curves`, version
// figée) : eBay signe en ECDSA avec SHA-1, combinaison que l'API Web Crypto ne
// garantit pas sur toutes les versions du moteur.
import { p256 } from 'npm:@noble/curves@1.9.7/p256'
import { p384 } from 'npm:@noble/curves@1.9.7/p384'
import { ebayBase } from './ebay.ts'

/** Résultat : `status` 412 = signature refusée, 500 = vérification impossible (eBay réessaiera). */
export type SignatureCheck = { ok: true } | { ok: false; status: 412 | 500; reason: string }

interface PublicKey {
  curve: 'p256' | 'p384'
  point: Uint8Array
  hash: string
}

const KEY_TTL_MS = 60 * 60 * 1000 // eBay recommande de garder la clé une heure
const UNKNOWN_TTL_MS = 10 * 60 * 1000
const MAX_KEYS = 20
const MAX_UNKNOWN = 500
const APP_SCOPE = 'https://api.ebay.com/oauth/api_scope'
const KID_PATTERN = /^[A-Za-z0-9_-]{1,128}$/
const HASHES: Record<string, string> = { SHA1: 'SHA-1', SHA256: 'SHA-256', SHA384: 'SHA-384', SHA512: 'SHA-512' }

// Identifiants ASN.1 des courbes, tels qu'ils apparaissent dans la clé publique.
const OID_P256 = [0x2a, 0x86, 0x48, 0xce, 0x3d, 0x03, 0x01, 0x07]
const OID_P384 = [0x2b, 0x81, 0x04, 0x00, 0x22]

const keys = new Map<string, { key: PublicKey; exp: number }>()
const unknownKids = new Map<string, number>()
let appToken: { value: string; exp: number } | null = null

function env(name: string): string {
  return (Deno.env.get(name) ?? '').trim()
}

function fromBase64(text: string): Uint8Array {
  const bin = atob(text.replace(/-/g, '+').replace(/_/g, '/').replace(/\s+/g, ''))
  const out = new Uint8Array(bin.length)
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i)
  return out
}

function includes(bytes: Uint8Array, seq: number[]): boolean {
  outer: for (let i = 0; i + seq.length <= bytes.length; i++) {
    for (let j = 0; j < seq.length; j++) if (bytes[i + j] !== seq[j]) continue outer
    return true
  }
  return false
}

/** Lit une clé publique au format PEM (avec ou sans retours à la ligne). */
export function parsePublicKey(pem: string, digest?: string): PublicKey {
  const der = fromBase64(pem.replace(/-----(BEGIN|END) PUBLIC KEY-----/g, ''))
  const curve = includes(der, OID_P256) ? 'p256' : includes(der, OID_P384) ? 'p384' : null
  if (!curve) throw new Error('courbe de la clé publique non reconnue')
  // Le point non compressé (0x04 + X + Y) termine la structure.
  const size = curve === 'p256' ? 65 : 97
  const point = der.slice(der.length - size)
  if (point.length !== size || point[0] !== 0x04) throw new Error('clé publique mal formée')
  return { curve, point, hash: HASHES[(digest ?? 'SHA1').toUpperCase().replace(/-/g, '')] ?? 'SHA-1' }
}

async function applicationToken(): Promise<string> {
  if (appToken && appToken.exp > Date.now() + 60_000) return appToken.value
  const id = env('EBAY_CLIENT_ID')
  const secret = env('EBAY_CLIENT_SECRET')
  if (!id || !secret) throw new Error('EBAY_CLIENT_ID ou EBAY_CLIENT_SECRET manquant')
  const res = await fetch(`${ebayBase()}/identity/v1/oauth2/token`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/x-www-form-urlencoded',
      Authorization: 'Basic ' + btoa(`${id}:${secret}`),
    },
    body: new URLSearchParams({ grant_type: 'client_credentials', scope: APP_SCOPE }),
  })
  const data = await res.json().catch(() => ({}))
  if (!res.ok || !data.access_token) throw new Error(`jeton d'application eBay refusé (HTTP ${res.status})`)
  appToken = { value: data.access_token, exp: Date.now() + (Number(data.expires_in) || 7200) * 1000 }
  return appToken.value
}

/** Clé publique eBay pour ce `kid` ; `null` si eBay ne la connaît pas. */
async function publicKey(kid: string): Promise<PublicKey | null> {
  const now = Date.now()
  const hit = keys.get(kid)
  if (hit && hit.exp > now) return hit.key
  const unknownUntil = unknownKids.get(kid)
  if (unknownUntil && unknownUntil > now) return null

  const res = await fetch(`${ebayBase()}/commerce/notification/v1/public_key/${kid}`, {
    headers: { Authorization: `Bearer ${await applicationToken()}`, Accept: 'application/json' },
  })
  if (res.status === 400 || res.status === 404) {
    await res.body?.cancel()
    // Mémorise les identifiants inconnus : une rafale de fausses notifications ne
    // doit pas se transformer en rafale d'appels à eBay.
    if (unknownKids.size >= MAX_UNKNOWN) unknownKids.clear()
    unknownKids.set(kid, now + UNKNOWN_TTL_MS)
    return null
  }
  if (res.status === 401) appToken = null
  if (!res.ok) {
    await res.body?.cancel()
    throw new Error(`clé publique eBay indisponible (HTTP ${res.status})`)
  }
  const data = (await res.json()) as { key?: string; digest?: string }
  if (typeof data.key !== 'string') throw new Error('réponse eBay sans clé publique')
  const key = parsePublicKey(data.key, data.digest)
  if (keys.size >= MAX_KEYS) keys.clear()
  keys.set(kid, { key, exp: now + KEY_TTL_MS })
  return key
}

/** Contrôle une signature ECDSA (DER) sur `message` avec une clé déjà lue. */
export async function verifyWithKey(key: PublicKey, signature: Uint8Array, message: Uint8Array): Promise<boolean> {
  const digest = new Uint8Array(await crypto.subtle.digest(key.hash, message as BufferSource))
  try {
    return (key.curve === 'p256' ? p256 : p384).verify(signature, digest, key.point, { lowS: false, prehash: false })
  } catch {
    return false
  }
}

/**
 * Vérifie qu'une notification vient bien d'eBay.
 * `rawBody` est le corps exactement tel qu'il a été reçu.
 */
export async function verifyEbaySignature(rawBody: string, header: string | null): Promise<SignatureCheck> {
  if (!header) return { ok: false, status: 412, reason: 'en-tête x-ebay-signature absent' }

  let kid = ''
  let signature: Uint8Array
  try {
    const parsed = JSON.parse(new TextDecoder().decode(fromBase64(header.trim()))) as Record<string, unknown>
    kid = typeof parsed.kid === 'string' ? parsed.kid : ''
    signature = fromBase64(typeof parsed.signature === 'string' ? parsed.signature : '')
  } catch {
    return { ok: false, status: 412, reason: 'en-tête x-ebay-signature illisible' }
  }
  // Le `kid` est inséré dans une adresse eBay : on n'accepte qu'un identifiant simple.
  if (!KID_PATTERN.test(kid) || !signature.length) {
    return { ok: false, status: 412, reason: 'en-tête x-ebay-signature incomplet' }
  }

  let key: PublicKey | null
  try {
    key = await publicKey(kid)
  } catch (e) {
    return { ok: false, status: 500, reason: e instanceof Error ? e.message : 'clé publique eBay indisponible' }
  }
  if (!key) return { ok: false, status: 412, reason: 'clé de signature inconnue chez eBay' }

  const encoder = new TextEncoder()
  if (await verifyWithKey(key, signature, encoder.encode(rawBody))) return { ok: true }
  // Le kit officiel d'eBay contrôle la forme compacte du JSON : on l'accepte aussi,
  // au cas où un intermédiaire aurait modifié les espaces du corps.
  try {
    const compact = JSON.stringify(JSON.parse(rawBody))
    if (compact !== rawBody && (await verifyWithKey(key, signature, encoder.encode(compact)))) return { ok: true }
  } catch {
    /* corps non JSON : la signature reste refusée */
  }
  return { ok: false, status: 412, reason: 'signature invalide' }
}
