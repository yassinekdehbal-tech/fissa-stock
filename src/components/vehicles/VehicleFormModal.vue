<script setup lang="ts">
import { reactive, ref, watch } from 'vue'
import { useVehiclesStore } from '@/stores/vehicles'
import type { VehicleInput } from '@/stores/vehicles'
import { useToast } from '@/composables/useToast'
import type { DonorVehicle } from '@/utils/vehicle'
import BaseModal from '@/components/ui/BaseModal.vue'

/** Création ou modification de la fiche d'un véhicule démonté. */
const props = defineProps<{ open: boolean; vehicle?: DonorVehicle | null }>()
const emit = defineEmits<{ close: []; saved: [id: string] }>()

const vehicles = useVehiclesStore()
const { toast } = useToast()

interface Form {
  label: string
  plate: string
  vin: string
  seller: string
  docRef: string
  purchaseDate: string
  purchasePrice: number | ''
  fees: number | ''
  carcassResale: number | ''
  notes: string
}

const today = () => new Date().toISOString().slice(0, 10)
const blank = (): Form => ({ label: '', plate: '', vin: '', seller: '', docRef: '', purchaseDate: today(), purchasePrice: '', fees: '', carcassResale: '', notes: '' })
const form = reactive<Form>(blank())
const saving = ref(false)

watch(() => props.open, (open) => {
  if (!open) return
  const v = props.vehicle
  Object.assign(form, v
    ? { label: v.label, plate: v.plate, vin: v.vin, seller: v.seller, docRef: v.docRef, purchaseDate: v.purchaseDate || today(), purchasePrice: v.purchasePrice, fees: v.fees || '', carcassResale: v.carcassResale || '', notes: v.notes }
    : blank())
})

/** Montant saisi : vide = 0 ; null = invalide. */
function amount(value: number | ''): number | null {
  if (value === '' || value === null || value === undefined) return 0
  const n = Number(value)
  return Number.isFinite(n) && n >= 0 ? Math.round(n * 100) / 100 : null
}

async function save() {
  if (saving.value) return
  if (!form.label.trim()) { toast('Indiquez le véhicule (marque et modèle)', true); return }
  const purchasePrice = amount(form.purchasePrice)
  const fees = amount(form.fees)
  const carcassResale = amount(form.carcassResale)
  if (purchasePrice === null || fees === null || carcassResale === null) { toast('Montant invalide', true); return }
  if (!form.purchaseDate) { toast("Indiquez la date d'achat", true); return }
  const input: VehicleInput = {
    label: form.label, plate: form.plate, vin: form.vin, seller: form.seller, docRef: form.docRef,
    purchaseDate: form.purchaseDate, purchasePrice, fees, carcassResale, notes: form.notes,
  }
  saving.value = true
  try {
    if (props.vehicle) {
      await vehicles.update(props.vehicle.id, input)
      toast('Véhicule modifié')
      emit('saved', props.vehicle.id)
    } else {
      const created = await vehicles.create(input)
      toast('Véhicule créé')
      emit('saved', created.id)
    }
    emit('close')
  } catch (e) {
    toast(e instanceof Error ? e.message : String(e), true)
  } finally {
    saving.value = false
  }
}
</script>

<template>
  <BaseModal :open="open" :title="vehicle ? 'Modifier le véhicule' : 'Nouveau véhicule démonté'" max-width="560px" @close="emit('close')">
    <form class="space-y-3" novalidate @submit.prevent="save">
      <div>
        <label class="label" for="veh-label">Véhicule</label>
        <input id="veh-label" v-model="form.label" class="input" maxlength="120" placeholder="Renault Trafic II 2.0 dCi 2012" autocomplete="off">
      </div>
      <div class="grid grid-cols-2 gap-3">
        <div>
          <label class="label" for="veh-plate">Immatriculation</label>
          <input id="veh-plate" v-model="form.plate" class="input uppercase" maxlength="20" placeholder="AB-123-CD" autocomplete="off">
        </div>
        <div>
          <label class="label" for="veh-vin">N° de série (VIN)</label>
          <input id="veh-vin" v-model="form.vin" class="input uppercase" maxlength="20" autocomplete="off">
        </div>
        <div>
          <label class="label" for="veh-seller">Acheté à</label>
          <input id="veh-seller" v-model="form.seller" class="input" maxlength="80" placeholder="FISSA AUTO" autocomplete="off">
        </div>
        <div>
          <label class="label" for="veh-date">Date d'achat</label>
          <input id="veh-date" v-model="form.purchaseDate" type="date" class="input">
        </div>
      </div>

      <div class="grid grid-cols-3 gap-3 items-end">
        <div>
          <label class="label" for="veh-price">Prix d'achat HT (€)</label>
          <input id="veh-price" v-model="form.purchasePrice" type="number" step="0.01" min="0" inputmode="decimal" class="input text-right" placeholder="1000">
        </div>
        <div>
          <label class="label" for="veh-fees">Frais (€)</label>
          <input id="veh-fees" v-model="form.fees" type="number" step="0.01" min="0" inputmode="decimal" class="input text-right" placeholder="0">
        </div>
        <div>
          <label class="label" for="veh-carcass">Carcasse (€)</label>
          <input id="veh-carcass" v-model="form.carcassResale" type="number" step="0.01" min="0" inputmode="decimal" class="input text-right" placeholder="0">
        </div>
      </div>
      <p class="text-[11px] text-gray-500 leading-snug -mt-1">
        Tous les montants se saisissent hors taxes, la TVA étant comptée à 20 %. Les frais couvrent le transport ou la dépollution. Carcasse : ce que sa revente a rapporté, une fois le véhicule démonté.
      </p>

      <div>
        <label class="label" for="veh-doc">N° de facture</label>
        <input id="veh-doc" v-model="form.docRef" class="input" maxlength="60" autocomplete="off">
      </div>
      <div>
        <label class="label" for="veh-notes">Notes</label>
        <textarea id="veh-notes" v-model="form.notes" class="input" rows="2" maxlength="500"></textarea>
      </div>

      <div class="flex justify-end gap-2 pt-1">
        <button type="button" class="btn btn-secondary" @click="emit('close')">Annuler</button>
        <button type="submit" class="btn btn-primary" :disabled="saving">{{ vehicle ? 'Enregistrer' : 'Créer le véhicule' }}</button>
      </div>
    </form>
  </BaseModal>
</template>
