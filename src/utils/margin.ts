/**
 * Marges : calculs à partir des lignes de coût figé (`margin_lines`).
 * Les prix de vente sont TTC (TVA 20 %), les coûts HT. Une ligne sans coût
 * connu n'entre pas dans la marge : elle est comptée à part, jamais à 100 %.
 */
export const TVA = 1.2

export type MarginKind = 'comptoir' | 'chantier' | 'marketplace'
export type CostSource = 'reception' | 'reconstitue' | 'inconnu'

export interface MarginLine {
  id: string
  kind: MarginKind
  soldAt: string
  /** N° du ticket, du devis, ou canal de vente en ligne. */
  doc: string
  saleId: string | null
  saleItemId: string | null
  movementId: string | null
  interventionId: string | null
  pieceId: string | null
  ref: string
  name: string
  cat: string
  supplier: string
  condition: string
  /** Négatif : pose annulée à l'atelier. */
  qty: number
  /** Prix payé à l'unité, TTC, remise du ticket déduite. */
  unitPrice: number
  /** Coût unitaire HT figé à la vente ; null = inconnu. */
  unitCost: number | null
  costSource: CostSource
  /** Part du remboursement client, TTC. */
  refund: number
  /** Quantité revenue en stock ou repartie chez le fournisseur : coût récupéré. */
  qtyBack: number
}

export interface LineFigures {
  revenueHT: number
  /** null = coût inconnu. */
  cost: number | null
  margin: number | null
}

export function lineFigures(l: MarginLine): LineFigures {
  const revenueHT = (l.qty * l.unitPrice - l.refund) / TVA
  const cost = l.unitCost === null ? null : (l.qty - l.qtyBack) * l.unitCost
  return { revenueHT, cost, margin: cost === null ? null : revenueHT - cost }
}

export interface MarginSummary {
  /** Chiffre d'affaires HT de toutes les lignes. */
  revenueHT: number
  /** Part dont le coût est connu : la marge se calcule dessus. */
  knownRevenueHT: number
  /** Part dont le coût est inconnu. */
  unknownRevenueHT: number
  cost: number
  margin: number
  /** Taux de marge sur le chiffre d'affaires au coût connu ; null si aucun. */
  rate: number | null
  unknownLines: number
}

export function summarize(lines: MarginLine[]): MarginSummary {
  const s: MarginSummary = { revenueHT: 0, knownRevenueHT: 0, unknownRevenueHT: 0, cost: 0, margin: 0, rate: null, unknownLines: 0 }
  for (const l of lines) {
    const f = lineFigures(l)
    s.revenueHT += f.revenueHT
    if (f.cost === null) {
      s.unknownRevenueHT += f.revenueHT
      if (l.qty > 0) s.unknownLines++
    } else {
      s.knownRevenueHT += f.revenueHT
      s.cost += f.cost
      s.margin += f.margin ?? 0
    }
  }
  s.rate = s.knownRevenueHT > 0.005 ? s.margin / s.knownRevenueHT : null
  return s
}

export interface MarginGroup extends MarginSummary {
  key: string
  lines: MarginLine[]
}

/** Regroupe les lignes (par catégorie, fournisseur, ticket…) et résume chaque groupe. */
export function groupMargins(lines: MarginLine[], keyOf: (l: MarginLine) => string): MarginGroup[] {
  const map = new Map<string, MarginLine[]>()
  for (const l of lines) {
    const k = keyOf(l)
    const list = map.get(k)
    if (list) list.push(l)
    else map.set(k, [l])
  }
  return [...map.entries()].map(([key, list]) => ({ key, lines: list, ...summarize(list) }))
}

export function formatRate(rate: number | null): string {
  return rate === null ? '—' : Math.round(rate * 100) + ' %'
}
