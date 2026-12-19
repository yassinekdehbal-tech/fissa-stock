/**
 * Rentabilité d'un véhicule démonté. Le coût est porté par le véhicule, pas
 * réparti sur ses pièces : on compare ce qu'il a coûté (achat + frais) à ce
 * qu'il a rapporté (ventes de ses pièces, hors taxes, retours déduits, plus la
 * revente de la carcasse), au fil des ventes.
 */
import { lineFigures, TVA } from '@/utils/margin'
import type { MarginLine } from '@/utils/margin'

export interface DonorVehicle {
  id: string
  label: string
  plate: string
  vin: string
  seller: string
  docRef: string
  /** Date d'achat (AAAA-MM-JJ). */
  purchaseDate: string
  /** Prix d'achat hors taxes. */
  purchasePrice: number
  fees: number
  carcassResale: number
  notes: string
  closedAt: string | null
  createdAt: string
}

/** Ce qu'il faut connaître d'une pièce rattachée. */
export interface VehiclePiece {
  id: string
  qty: number
  /** Prix affiché, TTC. */
  price: number
  archived: boolean
}

export interface VehicleSale {
  line: MarginLine
  revenueHT: number
  /** Cumul récupéré après cette vente, carcasse comprise. */
  cumulative: number
}

export interface VehicleFigures {
  /** Achat + frais. */
  cost: number
  carcass: number
  /** Ventes des pièces, hors taxes, remboursements déduits. */
  salesHT: number
  /** Ventes + carcasse. */
  recovered: number
  /** Récupéré moins coût : négatif = reste à récupérer, positif = bénéfice. */
  result: number
  /** Part du coût déjà récupérée (0 à 1, peut dépasser 1) ; null si le coût est nul. */
  progress: number | null
  /** Date de la vente qui a fait passer le véhicule en bénéfice. */
  breakEvenAt: string | null
  /** Jours entre l'achat et le point mort. */
  breakEvenDays: number | null
  piecesTotal: number
  /** Pièces rattachées encore en stock (fiches) et leurs unités. */
  piecesInStock: number
  unitsInStock: number
  /** Unités vendues, retours remis en stock déduits. */
  unitsSold: number
  /** Stock restant au prix affiché, hors taxes. */
  stockValueHT: number
  /** Résultat si tout le stock restant part au prix affiché. */
  projected: number
  lastSaleAt: string | null
  /** Ventes de la plus ancienne à la plus récente. */
  sales: VehicleSale[]
}

const round2 = (n: number) => Math.round(n * 100) / 100

export function vehicleFigures(v: Pick<DonorVehicle, 'purchasePrice' | 'fees' | 'carcassResale' | 'purchaseDate'>, pieces: VehiclePiece[], lines: MarginLine[]): VehicleFigures {
  const ids = new Set(pieces.map((p) => p.id))
  const cost = round2(v.purchasePrice + v.fees)
  const carcass = round2(v.carcassResale)

  const own = lines
    .filter((l) => l.pieceId !== null && ids.has(l.pieceId))
    .sort((a, b) => new Date(a.soldAt).getTime() - new Date(b.soldAt).getTime())

  let cumulative = carcass
  let unitsSold = 0
  let breakEvenAt: string | null = null
  const sales: VehicleSale[] = []
  for (const line of own) {
    const revenueHT = lineFigures(line).revenueHT
    const before = cumulative
    cumulative += revenueHT
    unitsSold += line.qty - line.qtyBack
    // Le point mort est la dernière vente qui fait passer le cumul au-dessus du coût
    if (cost > 0) {
      if (before < cost - 0.005 && cumulative >= cost - 0.005) breakEvenAt = line.soldAt
      else if (cumulative < cost - 0.005) breakEvenAt = null
    }
    sales.push({ line, revenueHT, cumulative: round2(cumulative) })
  }

  const salesHT = round2(cumulative - carcass)
  const recovered = round2(cumulative)
  const result = round2(recovered - cost)

  const stocked = pieces.filter((p) => !p.archived && p.qty > 0)
  const stockValueHT = round2(stocked.reduce((a, p) => a + (p.qty * (p.price || 0)) / TVA, 0))

  let breakEvenDays: number | null = null
  if (breakEvenAt) {
    const start = Date.parse(v.purchaseDate)
    if (!Number.isNaN(start)) breakEvenDays = Math.max(0, Math.round((new Date(breakEvenAt).getTime() - start) / 86400000))
  }

  return {
    cost, carcass, salesHT, recovered, result,
    progress: cost > 0 ? recovered / cost : null,
    breakEvenAt, breakEvenDays,
    piecesTotal: pieces.length,
    piecesInStock: stocked.length,
    unitsInStock: stocked.reduce((a, p) => a + p.qty, 0),
    unitsSold,
    stockValueHT,
    projected: round2(result + stockValueHT),
    lastSaleAt: own.length ? own[own.length - 1].soldAt : null,
    sales,
  }
}

/** Immatriculation telle qu'on l'enregistre : majuscules, sans espaces autour. */
export function normalizePlate(plate: string): string {
  return plate.replace(/\s+/g, ' ').trim().toUpperCase()
}
