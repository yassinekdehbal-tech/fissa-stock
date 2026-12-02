// Fonction Edge `ebay-account-deletion` — point de terminaison exigé par eBay pour
// toute clé Production : « Marketplace account deletion/closure notifications ».
// Sans lui, le jeu de clés est marqué « Non conforme » et les jetons utilisateur
// ne peuvent pas être générés.
//
// Deux échanges, décrits dans
// https://developer.ebay.com/develop/guides-v2/marketplace-user-account-deletion/marketplace-user-account-deletion :
//   - GET  ?challenge_code=…  → eBay vérifie que l'URL nous appartient. Réponse :
//          { challengeResponse: sha256(challenge_code + jeton de vérification + URL) }
//   - POST { metadata, notification }  → un membre eBay a demandé l'effacement de ses
//          données ; on vérifie la signature d'eBay, on anonymise ce qui le concerne,
//          puis on accuse réception (200).
//
// Secrets : EBAY_VERIFICATION_TOKEN (32 à 80 caractères, le même que celui saisi sur
// developer.ebay.com → Alertes et notifications), EBAY_CLIENT_ID et EBAY_CLIENT_SECRET
// (pour récupérer la clé publique d'eBay) et, facultatif, EBAY_DELETION_ENDPOINT si
// l'URL publique diffère de celle du projet Supabase.
//
// Sécurité : non protégée par JWT (appelée par eBay). Le GET exige le challenge_code.
// Le POST n'est traité que si l'en-tête `x-ebay-signature` est une signature valide
// d'eBay sur le corps reçu ; sinon réponse 412 et rien n'est modifié. eBay renvoie
// une notification tant qu'elle n'est pas acquittée : on ne répond 200 qu'une fois
// l'anonymisation faite.
import { createClient } from 'jsr:@supabase/supabase-js@2'
import { verifyEbaySignature } from '../_shared/ebay-signature.ts'

const PROJECT_URL = (Deno.env.get('SUPABASE_URL') ?? '').replace(/\/$/, '')
const ENDPOINT =
  (Deno.env.get('EBAY_DELETION_ENDPOINT') ?? '').trim() || `${PROJECT_URL}/functions/v1/ebay-account-deletion`
const MAX_BODY = 64 * 1024
const DELETION_TOPIC = 'MARKETPLACE_ACCOUNT_DELETION'

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })
}

async function sha256Hex(text: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text))
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('')
}

/**
 * Anonymise les commandes de ce pseudo eBay. Le contact acheteur se termine par
 * « eBay : pseudo » (voir `shipToText`). La base présélectionne, la comparaison
 * exacte est faite ici : les caractères jokers d'un pseudo (`_`, `*`, `%`) ne
 * doivent jamais toucher les commandes d'un autre acheteur.
 */
async function anonymize(username: string): Promise<number> {
  const sb = createClient(PROJECT_URL, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!)
  const wanted = `ebay : ${username}`.toLowerCase()
  const loose = username.replace(/[%_*\(),"]/g, '_')
  const { data, error } = await sb
    .from('marketplace_orders')
    .select('id, buyer_contact')
    .ilike('buyer_contact', `%eBay : ${loose}%`)
  if (error) throw new Error(error.message)
  const ids = (data ?? [])
    .filter((row) =>
      String(row.buyer_contact ?? '')
        .split(' · ')
        .some((part) => part.trim().toLowerCase() === wanted),
    )
    .map((row) => row.id as string)
  if (!ids.length) return 0
  const { error: updateError } = await sb
    .from('marketplace_orders')
    .update({ buyer_name: 'compte eBay supprimé', buyer_address: '', buyer_contact: '' })
    .in('id', ids)
  if (updateError) throw new Error(updateError.message)
  return ids.length
}

export async function handler(req: Request): Promise<Response> {
  const token = (Deno.env.get('EBAY_VERIFICATION_TOKEN') ?? '').trim()
  if (!token) return json({ error: 'EBAY_VERIFICATION_TOKEN manquant' }, 500)

  if (req.method === 'GET') {
    const code = new URL(req.url).searchParams.get('challenge_code')
    if (!code) return json({ error: 'challenge_code requis' }, 400)
    return json({ challengeResponse: await sha256Hex(code + token + ENDPOINT) })
  }

  if (req.method !== 'POST') return json({ error: 'méthode non autorisée' }, 405)

  const raw = await req.text()
  if (raw.length > MAX_BODY) return json({ error: 'corps trop volumineux' }, 413)

  // Rien n'est lu ni modifié tant que la signature d'eBay n'est pas vérifiée.
  const check = await verifyEbaySignature(raw, req.headers.get('x-ebay-signature'))
  if (!check.ok) {
    console.warn(`ebay-account-deletion: notification refusée (${check.status}) : ${check.reason}`)
    return json({ error: check.status === 412 ? 'signature refusée' : 'vérification impossible' }, check.status)
  }

  let body: Record<string, unknown> = {}
  try {
    body = JSON.parse(raw)
  } catch {
    /* corps signé mais non JSON : rien à traiter */
  }
  const topic = ((body.metadata ?? {}) as Record<string, unknown>).topic
  const notif = (body.notification ?? {}) as Record<string, unknown>
  const data = (notif.data ?? {}) as Record<string, unknown>
  const username = typeof data.username === 'string' ? data.username.trim() : ''

  if (topic === DELETION_TOPIC && username && PROJECT_URL) {
    try {
      const count = await anonymize(username)
      if (count) console.log(`ebay-account-deletion: ${count} commande(s) anonymisée(s)`)
    } catch (e) {
      // Pas d'accusé de réception : eBay renverra la notification.
      console.error('ebay-account-deletion: anonymisation impossible', e)
      return json({ error: 'anonymisation impossible' }, 500)
    }
  }
  return json({ ok: true })
}

Deno.serve(handler)
