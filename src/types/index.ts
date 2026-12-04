export type PieceSource = 'don' | 'demontage' | 'reutilisation' | 'lot-occasion' | 'grossiste-neuf' | 'web' | 'autre'

/** Pièce neuve (achetée à un fournisseur pour la revente) ou d'occasion (don, démontage, réutilisation…). */
export type PieceCondition = 'neuve' | 'occasion'

/** Provenances proposées selon le type de pièce. */
export const SOURCES_BY_CONDITION: Record<PieceCondition, PieceSource[]> = {
  neuve: ['grossiste-neuf', 'web'],
  occasion: ['demontage', 'don', 'reutilisation', 'lot-occasion', 'autre'],
}
export const SOURCE_LABELS: Record<PieceSource, string> = {
  demontage: 'Démontage', don: 'Don', reutilisation: 'Réutilisation', 'lot-occasion': "Lot d'occasion",
  'grossiste-neuf': 'Grossiste / fournisseur', web: 'Achat web', autre: 'Autre',
}

/** Photos guidées à la prise de vue : 3 angles différents obligatoires pour une pièce d'occasion. */
export const PHOTO_SLOTS: Record<PieceCondition, { label: string; hint: string; required: boolean }[]> = {
  occasion: [
    { label: "Vue d'ensemble", hint: 'La pièce entière, de face', required: true },
    { label: 'Autre angle', hint: 'Dos, côté ou dessous', required: true },
    { label: 'Référence / défauts', hint: 'Étiquette, gravure, usure visible', required: true },
  ],
  neuve: [
    { label: 'Produit', hint: 'Emballage ou pièce', required: false },
  ],
}

export interface Piece {
  _id?: string
  ref: string
  name: string
  cat: PieceCategory
  /** Sous-catégorie (libellé libre, proposé depuis la table `subcategories`). */
  subcat: string
  vehicle: string
  oem: string
  /** Référence article chez le fournisseur (celle que donne son site / sa facture). */
  supplierRef: string
  /** Code-barres fournisseur (EAN) lu sur l'emballage. */
  ean: string
  /** Références associées au fil des ventes (autres OEM, réf. d'autres fournisseurs). */
  altRefs: string[]
  supplier: string
  donor: string
  source: PieceSource
  condition: PieceCondition
  /** Quantité vendable (comptoir, boutique). */
  qty: number
  /** Quantité sur l'étagère mais réservée à un chantier de l'atelier. */
  reserved?: number
  price: number
  threshold?: number
  zone: string
  etat: PieceState
  compat: string
  /** Photo principale (= première de `photos`, conservée pour les écrans existants). */
  photo: string
  photos: string[]
  notes: string
  fmt: 'CODE128' | 'CODE39'
  added: string
  archived: boolean
  publishable?: boolean
}

/** Clé d'une catégorie (paramétrée par l'administrateur, table `categories`). */
export type PieceCategory = string

export type PieceState = 'Neuf' | 'Bon état' | 'Très bon état' | 'État moyen' | 'Pour pièces'

export interface HistoryEntry {
  _id?: string
  type: 'vente' | 'ajout' | 'modif' | 'suppression' | 'connexion' | 'retour' | 'retour-client'
  ref: string
  name: string
  qty?: number
  prixVente?: number
  prixCatalogue?: number
  remise?: number
  payment?: string
  client?: string
  /** N° de ticket de la vente comptoir, ou n° du bon de retour. */
  ticket?: string
  user: string
  device?: string
  ts: number
  date: string
}

export interface User {
  _id?: string
  id: string
  name: string
  role: 'admin' | 'user'
  pwd: string
  hashed?: boolean
  perms: UserPermissions
}

export interface UserPermissions {
  magasinier?: boolean
  vendeur?: boolean
  historique?: boolean
  /** Personne de confiance : dérogations, pointage des avoirs fournisseur. */
  responsable?: boolean
  /** Livreur : valide par scan la remise des retours au fournisseur. */
  livreur?: boolean
}

export interface CartItem {
  piece: Piece
  qty: number
  prixUnitaire: number
}

export interface CategoryInfo {
  label: string
  icon: string
  color: string
  bgClass: string
  textClass: string
  borderClass: string
}

/** Catégorie de pièce telle que gérée par l'administrateur. */
export interface Category {
  id: string
  key: string
  label: string
  /** 2 lettres majuscules sûres (sans I, O, Q) : préfixe des références générées. */
  code: string
  color: CategoryColor
  sort: number
  archived: boolean
  /** Retour commercial refusé pour cette catégorie, sauf dérogation d'un responsable. */
  returnsBlocked: boolean
}

/** Fournisseur de pièces neuves (table `suppliers`). */
export interface Supplier {
  id: string
  name: string
  website: string
  phone: string
  notes: string
  sort: number
  archived: boolean
  /** Lien de recherche sur le site du fournisseur, `{ref}` remplacé par la référence. */
  searchUrl: string
  /** Correspondance des colonnes du dernier fichier tarif importé. */
  importMapping: Record<string, string>
  catalogImportedAt: string | null
}

/** Ligne d'un catalogue (tarif) fournisseur importé. */
export interface SupplierCatalogHit {
  id: string
  supplierId: string
  supplierName: string
  searchUrl: string
  ref: string
  ean: string
  label: string
  family: string
  pricePublic: number | null
  priceNet: number | null
  discount: number | null
  match: 'ref' | 'ean' | 'ref-prefix' | 'label'
}

/** Sous-catégorie d'une catégorie (table `subcategories`). */
export interface Subcategory {
  id: string
  cat: string
  label: string
  sort: number
  archived: boolean
}

export type CategoryColor = 'red' | 'blue' | 'green' | 'orange' | 'violet' | 'amber' | 'teal' | 'pink' | 'gray'

/** Palette des catégories (classes écrites en toutes lettres pour Tailwind). */
export const CATEGORY_COLORS: Record<CategoryColor, Omit<CategoryInfo, 'label' | 'icon'>> = {
  red:    { color: '#ef4444', bgClass: 'bg-red-50',    textClass: 'text-red-700',    borderClass: 'border-red-200' },
  blue:   { color: '#3b82f6', bgClass: 'bg-blue-50',   textClass: 'text-blue-700',   borderClass: 'border-blue-200' },
  green:  { color: '#22c55e', bgClass: 'bg-green-50',  textClass: 'text-green-700',  borderClass: 'border-green-200' },
  orange: { color: '#f97316', bgClass: 'bg-orange-50', textClass: 'text-orange-700', borderClass: 'border-orange-200' },
  violet: { color: '#8b5cf6', bgClass: 'bg-violet-50', textClass: 'text-violet-700', borderClass: 'border-violet-200' },
  amber:  { color: '#f59e0b', bgClass: 'bg-amber-50',  textClass: 'text-amber-700',  borderClass: 'border-amber-200' },
  teal:   { color: '#14b8a6', bgClass: 'bg-teal-50',   textClass: 'text-teal-700',   borderClass: 'border-teal-200' },
  pink:   { color: '#ec4899', bgClass: 'bg-pink-50',   textClass: 'text-pink-700',   borderClass: 'border-pink-200' },
  gray:   { color: '#6b7280', bgClass: 'bg-gray-100',  textClass: 'text-gray-600',   borderClass: 'border-gray-200' },
}

/** Apparence d'une catégorie inconnue ou absente. */
export const UNKNOWN_CATEGORY: CategoryInfo = { label: '—', icon: '', ...CATEGORY_COLORS.gray }

/** `devis` : en préparation, rien n'est réservé. `annule` : devis refusé ou chantier annulé. */
export type InterventionStatus = 'devis' | 'todo' | 'in_progress' | 'done' | 'annule'
export const INTERVENTION_STATUS_LABELS: Record<InterventionStatus, string> = {
  devis: 'Devis',
  todo: 'À faire',
  in_progress: 'En cours',
  done: 'Terminé',
  annule: 'Annulé',
}

export interface InterventionPart {
  id?: string
  /** Pièce du stock ; vide pour une pièce hors stock, commandée pour le chantier. */
  pieceId: string
  ref: string
  name: string
  qty: number
  prixUnitaire: number
  /** Tenue pour le chantier : sortie du vendable, encore sur l'étagère. */
  qtyReserved: number
  /** Posée sur le véhicule. */
  qtyUsed: number
  /** Fournisseur d'une pièce hors stock. */
  supplierId: string
  /** Date de la coche « commandée », vide sinon. */
  orderedAt: string
}

/** Ligne de main d'œuvre d'un devis ; prix TTC par unité (heure ou forfait). */
export interface LaborLine {
  label: string
  qty: number
  prix: number
}

export type PaymentMethod = 'especes' | 'carte' | 'virement' | 'cheque'
export const PAYMENT_METHOD_LABELS: Record<PaymentMethod, string> = {
  especes: 'Espèces',
  carte: 'Carte',
  virement: 'Virement',
  cheque: 'Chèque',
}

export interface Intervention {
  _id?: string
  clientName: string
  clientPhone: string
  clientEmail: string
  vehicleMake: string
  vehicleModel: string
  vehiclePlate: string
  description: string
  notes: string
  status: InterventionStatus
  parts: InterventionPart[]
  /** Total TTC du devis : pièces et main d'œuvre (calculé par la base). */
  estimatedTotal: number
  dateScheduled: string
  dateCreated: string
  dateUpdated: string
  dateDone?: string
  /** N° du devis (`DEV-…`), attribué par la base à la création. */
  quoteNumber?: string
  labor?: LaborLine[]
  /** Acomptes et règlements encaissés, remboursements déduits. */
  paidTotal?: number
  acceptedAt?: string
  cancelledAt?: string
  cancelReason?: string
  invoiceId?: string
}

/** Origine d'une demande reçue depuis le portail public fissagroupe.fr. */
export type LeadKind = 'garage' | 'auto' | 'piece' | 'contact'
export type LeadStatus = 'nouveau' | 'traite' | 'archive'

export const LEAD_KIND_LABELS: Record<LeadKind, string> = {
  garage: 'Devis atelier',
  auto: 'Véhicule',
  piece: 'Pièce',
  contact: 'Contact',
}
export const LEAD_STATUS_LABELS: Record<LeadStatus, string> = {
  nouveau: 'Nouveau',
  traite: 'Traitée',
  archive: 'Archivée',
}

/** Demande entrante (table `leads`) : devis atelier, dépôt-vente, réservation de pièce, contact. */
export interface Lead {
  id: string
  kind: LeadKind
  name: string
  phone: string
  email: string
  vehicle: string
  message: string
  /** Pièce du stock visée par la demande (formulaire de la fiche publique). */
  pieceId: string | null
  /** Page du site d'où le formulaire a été envoyé. */
  page: string
  status: LeadStatus
  createdAt: string
}

/** Réception d'une pièce : prix d'achat et n° de BL / facture (table `stock_receipts`). */
export interface StockReceipt {
  id: string
  pieceId: string | null
  supplierName: string
  qty: number
  /** Prix d'achat unitaire HT ; null = non renseigné. */
  unitCost: number | null
  docRef: string
  receivedAt: string
}

/**
 * Bon de retour fournisseur.
 *  - preparation : pièces sorties du stock vendable, à faire valider par le livreur
 *  - remis : remis au fournisseur, avoir ou remboursement attendu
 *  - solde : avoir reçu et pointé (ou remboursement, ou clôture sans avoir)
 *  - annule : abandonné avant la remise, pièces réintégrées
 */
export type SupplierReturnStatus = 'preparation' | 'remis' | 'solde' | 'annule'
export const SUPPLIER_RETURN_STATUS_LABELS: Record<SupplierReturnStatus, string> = {
  preparation: 'À retourner',
  remis: 'Avoir en attente',
  solde: 'Soldé',
  annule: 'Annulé',
}

export type SupplierReturnReason =
  | 'erreur-commande' | 'erreur-modele' | 'defectueuse' | 'endommagee' | 'surstock' | 'retour-client' | 'autre'
export const SUPPLIER_RETURN_REASON_LABELS: Record<SupplierReturnReason, string> = {
  'erreur-commande': 'Erreur de commande',
  'erreur-modele': 'Mauvais modèle / non compatible',
  defectueuse: 'Pièce défectueuse',
  endommagee: 'Abîmée à la livraison',
  surstock: 'Invendue / surstock',
  'retour-client': 'Retour ou garantie client',
  autre: 'Autre',
}

export type SupplierCreditKind = 'avoir' | 'remboursement' | 'aucun'

export interface SupplierReturnLine {
  id: string
  returnId: string
  pieceId: string | null
  /** Faux pour une pièce jamais référencée (aucun mouvement de stock). */
  fromStock: boolean
  ref: string
  supplierRef: string
  ean: string
  name: string
  qty: number
  qtyScanned: number
  qtyRefused: number
  refusedOutcome: 'restock' | 'perte' | null
  refusedNote: string
  /** Prix d'achat unitaire HT attendu en avoir ; null = inconnu. */
  unitCost: number | null
  purchaseDoc: string
  reason: SupplierReturnReason
  reasonNote: string
  scannedAt: string | null
}

export interface SupplierReturn {
  id: string
  number: string
  supplierId: string
  status: SupplierReturnStatus
  notes: string
  rmaNumber: string
  createdBy: string | null
  createdAt: string
  handedBy: string | null
  handedAt: string | null
  receiverName: string
  /** Chemin de la photo du bon tamponné dans le bucket privé `documents`. */
  proofPath: string
  creditKind: SupplierCreditKind | null
  creditNumber: string
  creditAmount: number | null
  creditDate: string | null
  deductedInvoice: string
  settledAt: string | null
  lines: SupplierReturnLine[]
}

/** Retour client : parcours commercial (refusable) ou garantie pour défaut. */
export type CustomerReturnKind = 'commercial' | 'garantie'
export const CUSTOMER_RETURN_KIND_LABELS: Record<CustomerReturnKind, string> = {
  commercial: 'Retour commercial',
  garantie: 'Garantie',
}

export type CustomerReturnReason =
  | 'erreur-client' | 'incompatible' | 'plus-besoin' | 'defectueuse' | 'non-conforme' | 'autre'
export const CUSTOMER_RETURN_REASON_LABELS: Record<CustomerReturnReason, string> = {
  'erreur-client': 'Erreur du client',
  incompatible: 'Non compatible avec le véhicule',
  'plus-besoin': 'Plus besoin',
  defectueuse: 'Pièce défectueuse',
  'non-conforme': 'Non conforme à la vente',
  autre: 'Autre',
}
/** Motifs proposés selon le parcours. */
export const CUSTOMER_RETURN_REASONS: Record<CustomerReturnKind, CustomerReturnReason[]> = {
  commercial: ['erreur-client', 'incompatible', 'plus-besoin', 'autre'],
  garantie: ['defectueuse', 'non-conforme', 'autre'],
}

/** Ce que devient la pièce reprise. */
export type CustomerReturnOutcome = 'restock' | 'controle' | 'fournisseur' | 'rebut'
export const CUSTOMER_RETURN_OUTCOME_LABELS: Record<CustomerReturnOutcome, string> = {
  restock: 'Remise en vente',
  controle: 'Mise de côté pour contrôle',
  fournisseur: 'Renvoi au fournisseur',
  rebut: 'Rebut',
}

export interface CustomerReturnLine {
  id: string
  returnId: string
  saleItemId: string | null
  pieceId: string | null
  ref: string
  name: string
  qty: number
  /** Prix payé à l'unité, remise du ticket déduite. */
  unitPrice: number
  reason: CustomerReturnReason
  reasonNote: string
  outcome: CustomerReturnOutcome
  /** Décision prise après contrôle ; null tant que la pièce attend. */
  resolvedOutcome: Exclude<CustomerReturnOutcome, 'controle'> | null
  resolvedAt: string | null
  supplierReturnId: string | null
}

export interface CustomerReturn {
  id: string
  number: string
  saleId: string | null
  saleNumber: string
  kind: CustomerReturnKind
  status: 'valide' | 'annule'
  client: string
  notes: string
  refundMax: number
  refundAmount: number
  refundPayment: string | null
  overrideBy: string | null
  overrideReason: string
  createdBy: string | null
  createdAt: string
  cancelledAt: string | null
  cancelReason: string
  lines: CustomerReturnLine[]
}

/** Ligne d'un ticket de vente, avec ce qui peut encore être repris. */
export interface ReturnableItem {
  saleItemId: string
  pieceId: string | null
  ref: string
  name: string
  /** Catégorie actuelle de la pièce ; vide si la pièce a été supprimée. */
  cat: string
  qtySold: number
  qtyReturned: number
  /** Prix payé à l'unité, remise déduite. */
  unitPrice: number
}

/** Ticket de vente retrouvé pour un retour. */
export interface ReturnableSale {
  id: string
  number: string
  createdAt: string
  client: string
  payment: string | null
  discount: number
  total: number
  /** Déjà remboursé sur ce ticket, retours annulés exclus. */
  refunded: number
  items: ReturnableItem[]
}

/** Ligne du journal de caisse (table `cash_entries`) ; montant signé. */
export interface CashEntry {
  id: string
  kind: 'vente' | 'remboursement-client' | 'acompte' | 'reglement' | 'remboursement-fournisseur' | 'entree' | 'sortie'
  amount: number
  payment: string | null
  label: string
  note: string
  userId: string | null
  createdAt: string
}
export const CASH_KIND_LABELS: Record<CashEntry['kind'], string> = {
  vente: 'Vente',
  'remboursement-client': 'Remboursement client',
  acompte: 'Acompte',
  reglement: 'Règlement',
  'remboursement-fournisseur': 'Remboursement fournisseur',
  entree: 'Entrée de caisse',
  sortie: 'Sortie de caisse',
}
