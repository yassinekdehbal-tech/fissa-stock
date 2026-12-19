export type Json =
  | string
  | number
  | boolean
  | null
  | { [key: string]: Json | undefined }
  | Json[]

export type Database = {
  __InternalSupabase: {
    PostgrestVersion: '14.5'
  }
  public: {
    Tables: {
      intervention_parts: {
        Row: {
          ordered_at: string | null
          ordered_by: string | null
          qty_reserved: number
          qty_used: number
          supplier_id: string | null
          created_at: string
          id: string
          intervention_id: string
          name: string | null
          piece_id: string | null
          prix_unitaire: number
          qty: number
          ref: string | null
        }
        Insert: {
          ordered_at?: string | null
          ordered_by?: string | null
          qty_reserved?: number
          qty_used?: number
          supplier_id?: string | null
          created_at?: string
          id?: string
          intervention_id: string
          name?: string | null
          piece_id?: string | null
          prix_unitaire?: number
          qty?: number
          ref?: string | null
        }
        Update: {
          ordered_at?: string | null
          ordered_by?: string | null
          qty_reserved?: number
          qty_used?: number
          supplier_id?: string | null
          created_at?: string
          id?: string
          intervention_id?: string
          name?: string | null
          piece_id?: string | null
          prix_unitaire?: number
          qty?: number
          ref?: string | null
        }
        Relationships: []
      }
      interventions: {
        Row: {
          accepted_at: string | null
          accepted_by: string | null
          cancel_reason: string
          cancelled_at: string | null
          cancelled_by: string | null
          labor: Json
          paid_total: number
          quote_number: string | null
          client_email: string | null
          client_name: string | null
          client_phone: string | null
          created_by: string | null
          date_created: string
          date_done: string | null
          date_scheduled: string | null
          description: string | null
          estimated_total: number
          id: string
          invoice_id: string | null
          notes: string | null
          status: Database['public']['Enums']['intervention_status']
          updated_at: string
          vehicle_make: string | null
          vehicle_model: string | null
          vehicle_plate: string | null
        }
        Insert: {
          accepted_at?: string | null
          accepted_by?: string | null
          cancel_reason?: string
          cancelled_at?: string | null
          cancelled_by?: string | null
          labor?: Json
          paid_total?: number
          quote_number?: string | null
          client_email?: string | null
          client_name?: string | null
          client_phone?: string | null
          created_by?: string | null
          date_created?: string
          date_done?: string | null
          date_scheduled?: string | null
          description?: string | null
          estimated_total?: number
          id?: string
          invoice_id?: string | null
          notes?: string | null
          status?: Database['public']['Enums']['intervention_status']
          updated_at?: string
          vehicle_make?: string | null
          vehicle_model?: string | null
          vehicle_plate?: string | null
        }
        Update: {
          accepted_at?: string | null
          accepted_by?: string | null
          cancel_reason?: string
          cancelled_at?: string | null
          cancelled_by?: string | null
          labor?: Json
          paid_total?: number
          quote_number?: string | null
          client_email?: string | null
          client_name?: string | null
          client_phone?: string | null
          created_by?: string | null
          date_created?: string
          date_done?: string | null
          date_scheduled?: string | null
          description?: string | null
          estimated_total?: number
          id?: string
          invoice_id?: string | null
          notes?: string | null
          status?: Database['public']['Enums']['intervention_status']
          updated_at?: string
          vehicle_make?: string | null
          vehicle_model?: string | null
          vehicle_plate?: string | null
        }
        Relationships: []
      }
      invoices: {
        Row: {
          client_address: string | null
          client_email: string | null
          client_name: string | null
          client_phone: string | null
          created_by: string | null
          date_issued: string
          id: string
          intervention_id: string | null
          notes: string | null
          number: string | null
          status: Database['public']['Enums']['invoice_status']
          total_ht: number
          total_ttc: number
          total_tva: number
          tva_rate: number
          type: Database['public']['Enums']['invoice_type']
          updated_at: string
        }
        Insert: {
          id?: string
          number?: string | null
          type?: Database['public']['Enums']['invoice_type']
          status?: Database['public']['Enums']['invoice_status']
          intervention_id?: string | null
          client_name?: string | null
          client_address?: string | null
          client_phone?: string | null
          client_email?: string | null
          total_ht?: number
          tva_rate?: number
          total_tva?: number
          total_ttc?: number
          notes?: string | null
          date_issued?: string
          created_by?: string | null
          updated_at?: string
        }
        Update: {
          id?: string
          number?: string | null
          type?: Database['public']['Enums']['invoice_type']
          status?: Database['public']['Enums']['invoice_status']
          intervention_id?: string | null
          client_name?: string | null
          client_address?: string | null
          client_phone?: string | null
          client_email?: string | null
          total_ht?: number
          tva_rate?: number
          total_tva?: number
          total_ttc?: number
          notes?: string | null
          date_issued?: string
          created_by?: string | null
          updated_at?: string
        }
        Relationships: []
      }
      invoice_lines: {
        Row: {
          created_at: string
          id: string
          invoice_id: string
          kind: string
          label: string
          piece_id: string | null
          qty: number
          tva_rate: number
          unit_price_ht: number
        }
        Insert: {
          id?: string
          invoice_id: string
          label: string
          kind?: string
          piece_id?: string | null
          qty?: number
          unit_price_ht?: number
          tva_rate?: number
          created_at?: string
        }
        Update: {
          id?: string
          invoice_id?: string
          label?: string
          kind?: string
          piece_id?: string | null
          qty?: number
          unit_price_ht?: number
          tva_rate?: number
          created_at?: string
        }
        Relationships: []
      }
      leads: {
        Row: {
          created_at: string
          email: string
          id: string
          kind: string
          message: string
          name: string
          org_id: string
          page: string
          phone: string
          piece_id: string | null
          status: string
          vehicle: string
        }
        Insert: {
          created_at?: string
          email?: string
          id?: string
          kind: string
          message?: string
          name: string
          org_id?: string
          page?: string
          phone?: string
          piece_id?: string | null
          status?: string
          vehicle?: string
        }
        Update: {
          created_at?: string
          email?: string
          id?: string
          kind?: string
          message?: string
          name?: string
          org_id?: string
          page?: string
          phone?: string
          piece_id?: string | null
          status?: string
          vehicle?: string
        }
        Relationships: []
      }
      suppliers: {
        Row: {
          archived: boolean
          catalog_imported_at: string | null
          created_at: string
          id: string
          import_mapping: Json
          name: string
          notes: string
          org_id: string
          phone: string
          search_url: string
          sort: number
          website: string
        }
        Insert: {
          archived?: boolean
          catalog_imported_at?: string | null
          created_at?: string
          id?: string
          import_mapping?: Json
          name: string
          notes?: string
          org_id?: string
          phone?: string
          search_url?: string
          sort?: number
          website?: string
        }
        Update: {
          archived?: boolean
          catalog_imported_at?: string | null
          created_at?: string
          id?: string
          import_mapping?: Json
          name?: string
          notes?: string
          org_id?: string
          phone?: string
          search_url?: string
          sort?: number
          website?: string
        }
        Relationships: []
      }
      supplier_catalog: {
        Row: {
          discount: number | null
          ean: string
          family: string
          id: string
          imported_at: string
          label: string
          org_id: string
          price_net: number | null
          price_public: number | null
          ref: string
          ref_norm: string
          supplier_id: string
        }
        Insert: {
          discount?: number | null
          ean?: string
          family?: string
          id?: string
          imported_at?: string
          label?: string
          org_id?: string
          price_net?: number | null
          price_public?: number | null
          ref: string
          supplier_id: string
        }
        Update: {
          discount?: number | null
          ean?: string
          family?: string
          id?: string
          imported_at?: string
          label?: string
          org_id?: string
          price_net?: number | null
          price_public?: number | null
          ref?: string
          supplier_id?: string
        }
        Relationships: []
      }
      subcategories: {
        Row: {
          archived: boolean
          cat: string
          created_at: string
          id: string
          label: string
          org_id: string
          sort: number
        }
        Insert: {
          archived?: boolean
          cat: string
          created_at?: string
          id?: string
          label: string
          org_id?: string
          sort?: number
        }
        Update: {
          archived?: boolean
          cat?: string
          created_at?: string
          id?: string
          label?: string
          org_id?: string
          sort?: number
        }
        Relationships: []
      }
      categories: {
        Row: {
          archived: boolean
          code: string
          color: string
          created_at: string
          id: string
          key: string
          label: string
          org_id: string
          returns_blocked: boolean
          sort: number
        }
        Insert: {
          archived?: boolean
          code: string
          color?: string
          created_at?: string
          id?: string
          key: string
          label: string
          org_id?: string
          returns_blocked?: boolean
          sort?: number
        }
        Update: {
          archived?: boolean
          code?: string
          color?: string
          created_at?: string
          id?: string
          key?: string
          label?: string
          org_id?: string
          returns_blocked?: boolean
          sort?: number
        }
        Relationships: []
      }
      marketplace_orders: {
        Row: {
          amount: number
          buyer_address: string
          buyer_contact: string
          buyer_name: string
          carrier: string
          channel_id: string | null
          created_at: string
          currency: string
          delivered_at: string | null
          external_line_item_id: string | null
          external_listing_id: string | null
          external_order_id: string | null
          id: string
          name: string | null
          notes: string
          org_id: string
          paid_at: string | null
          payment_status: Database['public']['Enums']['order_payment_status']
          piece_id: string | null
          qty: number
          ref: string | null
          shipped_at: string | null
          shipping_status: Database['public']['Enums']['order_shipping_status']
          tracking_number: string
          tracking_synced: boolean
          updated_at: string
        }
        Insert: {
          amount?: number
          buyer_address?: string
          buyer_contact?: string
          buyer_name?: string
          carrier?: string
          channel_id?: string | null
          created_at?: string
          currency?: string
          delivered_at?: string | null
          external_line_item_id?: string | null
          external_listing_id?: string | null
          external_order_id?: string | null
          id?: string
          name?: string | null
          notes?: string
          org_id?: string
          paid_at?: string | null
          payment_status?: Database['public']['Enums']['order_payment_status']
          piece_id?: string | null
          qty?: number
          ref?: string | null
          shipped_at?: string | null
          shipping_status?: Database['public']['Enums']['order_shipping_status']
          tracking_number?: string
          tracking_synced?: boolean
          updated_at?: string
        }
        Update: {
          amount?: number
          buyer_address?: string
          buyer_contact?: string
          buyer_name?: string
          carrier?: string
          channel_id?: string | null
          created_at?: string
          currency?: string
          delivered_at?: string | null
          external_line_item_id?: string | null
          external_listing_id?: string | null
          external_order_id?: string | null
          id?: string
          name?: string | null
          notes?: string
          org_id?: string
          paid_at?: string | null
          payment_status?: Database['public']['Enums']['order_payment_status']
          piece_id?: string | null
          qty?: number
          ref?: string | null
          shipped_at?: string | null
          shipping_status?: Database['public']['Enums']['order_shipping_status']
          tracking_number?: string
          tracking_synced?: boolean
          updated_at?: string
        }
        Relationships: []
      }
      pieces: {
        Row: {
          reserved: number
          added: string
          alt_refs: string[]
          archived: boolean
          cat: string | null
          compat: string | null
          condition: string
          cost_price: number | null
          ean: string
          created_by: string | null
          donor: string | null
          etat: Database['public']['Enums']['piece_state'] | null
          fmt: Database['public']['Enums']['barcode_format']
          id: string
          name: string
          notes: string | null
          oem: string | null
          photo: string | null
          photos: string[]
          price: number
          publishable: boolean
          qty: number
          ref: string
          source: string
          subcat: string
          supplier: string | null
          supplier_ref: string
          threshold: number | null
          updated_at: string
          vehicle: string | null
          zone: string | null
        }
        Insert: {
          reserved?: number
          added?: string
          alt_refs?: string[]
          archived?: boolean
          cat?: string | null
          compat?: string | null
          condition?: string
          cost_price?: number | null
          ean?: string
          created_by?: string | null
          donor?: string | null
          etat?: Database['public']['Enums']['piece_state'] | null
          fmt?: Database['public']['Enums']['barcode_format']
          id?: string
          name: string
          notes?: string | null
          oem?: string | null
          photo?: string | null
          photos?: string[]
          price?: number
          publishable?: boolean
          qty?: number
          ref: string
          source?: string
          subcat?: string
          supplier?: string | null
          supplier_ref?: string
          threshold?: number | null
          updated_at?: string
          vehicle?: string | null
          zone?: string | null
        }
        Update: {
          reserved?: number
          added?: string
          alt_refs?: string[]
          archived?: boolean
          cat?: string | null
          compat?: string | null
          condition?: string
          cost_price?: number | null
          ean?: string
          created_by?: string | null
          donor?: string | null
          etat?: Database['public']['Enums']['piece_state'] | null
          fmt?: Database['public']['Enums']['barcode_format']
          id?: string
          name?: string
          notes?: string | null
          oem?: string | null
          photo?: string | null
          photos?: string[]
          price?: number
          publishable?: boolean
          qty?: number
          ref?: string
          source?: string
          subcat?: string
          supplier?: string | null
          supplier_ref?: string
          threshold?: number | null
          updated_at?: string
          vehicle?: string | null
          zone?: string | null
        }
        Relationships: []
      }
      profiles: {
        Row: {
          created_at: string
          id: string
          name: string | null
          org_id: string
          perm_historique: boolean
          perm_livreur: boolean
          perm_magasinier: boolean
          perm_responsable: boolean
          perm_vendeur: boolean
          role: Database['public']['Enums']['user_role']
          updated_at: string
          username: string | null
        }
        Insert: {
          created_at?: string
          id: string
          name?: string | null
          org_id?: string
          perm_historique?: boolean
          perm_livreur?: boolean
          perm_magasinier?: boolean
          perm_responsable?: boolean
          perm_vendeur?: boolean
          role?: Database['public']['Enums']['user_role']
          updated_at?: string
          username?: string | null
        }
        Update: {
          created_at?: string
          id?: string
          name?: string | null
          org_id?: string
          perm_historique?: boolean
          perm_livreur?: boolean
          perm_magasinier?: boolean
          perm_responsable?: boolean
          perm_vendeur?: boolean
          role?: Database['public']['Enums']['user_role']
          updated_at?: string
          username?: string | null
        }
        Relationships: []
      }
      publications: {
        Row: {
          channel_id: string
          date_published: string | null
          error_msg: string | null
          external_id: string | null
          id: string
          piece_id: string
          status: Database['public']['Enums']['publication_status']
          updated_at: string
          url: string | null
        }
        Insert: {
          channel_id: string
          date_published?: string | null
          error_msg?: string | null
          external_id?: string | null
          id?: string
          piece_id: string
          status?: Database['public']['Enums']['publication_status']
          updated_at?: string
          url?: string | null
        }
        Update: {
          channel_id?: string
          date_published?: string | null
          error_msg?: string | null
          external_id?: string | null
          id?: string
          piece_id?: string
          status?: Database['public']['Enums']['publication_status']
          updated_at?: string
          url?: string | null
        }
        Relationships: []
      }
      sale_items: {
        Row: {
          created_at: string
          id: string
          name: string | null
          piece_id: string | null
          prix_unitaire: number
          qty: number
          ref: string | null
          sale_id: string
        }
        Insert: {
          created_at?: string
          id?: string
          name?: string | null
          piece_id?: string | null
          prix_unitaire?: number
          qty?: number
          ref?: string | null
          sale_id: string
        }
        Update: {
          created_at?: string
          id?: string
          name?: string | null
          piece_id?: string | null
          prix_unitaire?: number
          qty?: number
          ref?: string | null
          sale_id?: string
        }
        Relationships: []
      }
      sales: {
        Row: {
          client: string | null
          created_at: string
          discount: number
          id: string
          number: string | null
          payment: Database['public']['Enums']['payment_method'] | null
          total: number
          user_id: string | null
        }
        Insert: {
          client?: string | null
          created_at?: string
          discount?: number
          id?: string
          number?: string | null
          payment?: Database['public']['Enums']['payment_method'] | null
          total?: number
          user_id?: string | null
        }
        Update: {
          client?: string | null
          created_at?: string
          discount?: number
          id?: string
          number?: string | null
          payment?: Database['public']['Enums']['payment_method'] | null
          total?: number
          user_id?: string | null
        }
        Relationships: []
      }
      sales_channels: {
        Row: {
          active: boolean
          config: Json
          created_at: string
          id: string
          integration: Database['public']['Enums']['channel_integration']
          key: Database['public']['Enums']['channel_key']
          label: string
        }
        Insert: {
          active?: boolean
          config?: Json
          created_at?: string
          id?: string
          integration?: Database['public']['Enums']['channel_integration']
          key: Database['public']['Enums']['channel_key']
          label: string
        }
        Update: {
          active?: boolean
          config?: Json
          created_at?: string
          id?: string
          integration?: Database['public']['Enums']['channel_integration']
          key?: Database['public']['Enums']['channel_key']
          label?: string
        }
        Relationships: []
      }
      stock_movements: {
        Row: {
          reserved_delta: number
          channel: Database['public']['Enums']['channel_key'] | null
          created_at: string
          id: string
          intervention_id: string | null
          name: string | null
          note: string | null
          piece_id: string | null
          prix: number | null
          qty_delta: number
          ref: string | null
          type: Database['public']['Enums']['movement_type']
          user_id: string | null
        }
        Insert: {
          reserved_delta?: number
          channel?: Database['public']['Enums']['channel_key'] | null
          created_at?: string
          id?: string
          intervention_id?: string | null
          name?: string | null
          note?: string | null
          piece_id?: string | null
          prix?: number | null
          qty_delta: number
          ref?: string | null
          type: Database['public']['Enums']['movement_type']
          user_id?: string | null
        }
        Update: {
          reserved_delta?: number
          channel?: Database['public']['Enums']['channel_key'] | null
          created_at?: string
          id?: string
          intervention_id?: string | null
          name?: string | null
          note?: string | null
          piece_id?: string | null
          prix?: number | null
          qty_delta?: number
          ref?: string | null
          type?: Database['public']['Enums']['movement_type']
          user_id?: string | null
        }
        Relationships: []
      }
      cash_entries: {
        Row: {
          intervention_id: string | null
          amount: number
          created_at: string
          customer_return_id: string | null
          id: string
          kind: string
          label: string
          note: string
          org_id: string
          payment: Database['public']['Enums']['payment_method'] | null
          sale_id: string | null
          supplier_return_id: string | null
          user_id: string | null
        }
        Insert: {
          intervention_id?: string | null
          amount: number
          created_at?: string
          customer_return_id?: string | null
          id?: string
          kind: string
          label?: string
          note?: string
          org_id?: string
          payment?: Database['public']['Enums']['payment_method'] | null
          sale_id?: string | null
          supplier_return_id?: string | null
          user_id?: string | null
        }
        Update: {
          intervention_id?: string | null
          amount?: number
          created_at?: string
          customer_return_id?: string | null
          id?: string
          kind?: string
          label?: string
          note?: string
          org_id?: string
          payment?: Database['public']['Enums']['payment_method'] | null
          sale_id?: string | null
          supplier_return_id?: string | null
          user_id?: string | null
        }
        Relationships: []
      }
      stock_receipts: {
        Row: {
          doc_ref: string
          id: string
          name: string
          org_id: string
          piece_id: string | null
          qty: number
          received_at: string
          ref: string
          supplier_id: string | null
          supplier_name: string
          unit_cost: number | null
          user_id: string | null
        }
        Insert: {
          doc_ref?: string
          id?: string
          name?: string
          org_id?: string
          piece_id?: string | null
          qty: number
          received_at?: string
          ref?: string
          supplier_id?: string | null
          supplier_name?: string
          unit_cost?: number | null
          user_id?: string | null
        }
        Update: {
          doc_ref?: string
          id?: string
          name?: string
          org_id?: string
          piece_id?: string | null
          qty?: number
          received_at?: string
          ref?: string
          supplier_id?: string | null
          supplier_name?: string
          unit_cost?: number | null
          user_id?: string | null
        }
        Relationships: []
      }
      customer_returns: {
        Row: {
          cancel_reason: string
          cancelled_at: string | null
          cancelled_by: string | null
          client: string
          created_at: string
          created_by: string | null
          id: string
          kind: string
          notes: string
          number: string
          org_id: string
          override_by: string | null
          override_reason: string
          refund_amount: number
          refund_max: number
          refund_payment: Database['public']['Enums']['payment_method'] | null
          sale_id: string | null
          sale_number: string
          status: string
        }
        Insert: {
          cancel_reason?: string
          cancelled_at?: string | null
          cancelled_by?: string | null
          client?: string
          created_at?: string
          created_by?: string | null
          id?: string
          kind: string
          notes?: string
          number: string
          org_id?: string
          override_by?: string | null
          override_reason?: string
          refund_amount?: number
          refund_max?: number
          refund_payment?: Database['public']['Enums']['payment_method'] | null
          sale_id?: string | null
          sale_number?: string
          status?: string
        }
        Update: {
          cancel_reason?: string
          cancelled_at?: string | null
          cancelled_by?: string | null
          client?: string
          created_at?: string
          created_by?: string | null
          id?: string
          kind?: string
          notes?: string
          number?: string
          org_id?: string
          override_by?: string | null
          override_reason?: string
          refund_amount?: number
          refund_max?: number
          refund_payment?: Database['public']['Enums']['payment_method'] | null
          sale_id?: string | null
          sale_number?: string
          status?: string
        }
        Relationships: []
      }
      customer_return_lines: {
        Row: {
          cat: string
          created_at: string
          id: string
          name: string
          org_id: string
          outcome: string
          piece_id: string | null
          qty: number
          reason: string
          reason_note: string
          ref: string
          resolved_at: string | null
          resolved_by: string | null
          resolved_outcome: string | null
          return_id: string
          sale_item_id: string | null
          supplier_return_id: string | null
          unit_price: number
        }
        Insert: {
          cat?: string
          created_at?: string
          id?: string
          name?: string
          org_id?: string
          outcome: string
          piece_id?: string | null
          qty: number
          reason: string
          reason_note?: string
          ref?: string
          resolved_at?: string | null
          resolved_by?: string | null
          resolved_outcome?: string | null
          return_id: string
          sale_item_id?: string | null
          supplier_return_id?: string | null
          unit_price?: number
        }
        Update: {
          cat?: string
          created_at?: string
          id?: string
          name?: string
          org_id?: string
          outcome?: string
          piece_id?: string | null
          qty?: number
          reason?: string
          reason_note?: string
          ref?: string
          resolved_at?: string | null
          resolved_by?: string | null
          resolved_outcome?: string | null
          return_id?: string
          sale_item_id?: string | null
          supplier_return_id?: string | null
          unit_price?: number
        }
        Relationships: []
      }
      supplier_returns: {
        Row: {
          created_at: string
          created_by: string | null
          credit_amount: number | null
          credit_date: string | null
          credit_kind: string | null
          credit_number: string
          deducted_invoice: string
          handed_at: string | null
          handed_by: string | null
          id: string
          notes: string
          number: string
          org_id: string
          proof_path: string
          receiver_name: string
          rma_number: string
          settled_at: string | null
          settled_by: string | null
          status: string
          supplier_id: string
          updated_at: string
        }
        Insert: {
          created_at?: string
          created_by?: string | null
          credit_amount?: number | null
          credit_date?: string | null
          credit_kind?: string | null
          credit_number?: string
          deducted_invoice?: string
          handed_at?: string | null
          handed_by?: string | null
          id?: string
          notes?: string
          number: string
          org_id?: string
          proof_path?: string
          receiver_name?: string
          rma_number?: string
          settled_at?: string | null
          settled_by?: string | null
          status?: string
          supplier_id: string
          updated_at?: string
        }
        Update: {
          created_at?: string
          created_by?: string | null
          credit_amount?: number | null
          credit_date?: string | null
          credit_kind?: string | null
          credit_number?: string
          deducted_invoice?: string
          handed_at?: string | null
          handed_by?: string | null
          id?: string
          notes?: string
          number?: string
          org_id?: string
          proof_path?: string
          receiver_name?: string
          rma_number?: string
          settled_at?: string | null
          settled_by?: string | null
          status?: string
          supplier_id?: string
          updated_at?: string
        }
        Relationships: []
      }
      supplier_return_lines: {
        Row: {
          created_at: string
          created_by: string | null
          ean: string
          from_stock: boolean
          id: string
          name: string
          org_id: string
          piece_id: string | null
          purchase_doc: string
          qty: number
          qty_refused: number
          qty_scanned: number
          reason: string
          reason_note: string
          ref: string
          refused_note: string
          refused_outcome: string | null
          return_id: string
          scanned_at: string | null
          scanned_by: string | null
          supplier_ref: string
          unit_cost: number | null
        }
        Insert: {
          created_at?: string
          created_by?: string | null
          ean?: string
          from_stock?: boolean
          id?: string
          name?: string
          org_id?: string
          piece_id?: string | null
          purchase_doc?: string
          qty: number
          qty_refused?: number
          qty_scanned?: number
          reason: string
          reason_note?: string
          ref: string
          refused_note?: string
          refused_outcome?: string | null
          return_id: string
          scanned_at?: string | null
          scanned_by?: string | null
          supplier_ref?: string
          unit_cost?: number | null
        }
        Update: {
          created_at?: string
          created_by?: string | null
          ean?: string
          from_stock?: boolean
          id?: string
          name?: string
          org_id?: string
          piece_id?: string | null
          purchase_doc?: string
          qty?: number
          qty_refused?: number
          qty_scanned?: number
          reason?: string
          reason_note?: string
          ref?: string
          refused_note?: string
          refused_outcome?: string | null
          return_id?: string
          scanned_at?: string | null
          scanned_by?: string | null
          supplier_ref?: string
          unit_cost?: number | null
        }
        Relationships: []
      }
    }
    Views: Record<never, never>
    Functions: {
      add_intervention_part: {
        Args: {
          p_intervention: string
          p_piece: string
          p_prix?: number
          p_qty: number
        }
        Returns: string
      }
      adjust_intervention_part: {
        Args: { p_part: string; p_delta: number }
        Returns: undefined
      }
      checkout_sale: {
        Args: {
          p_items: Json
          p_payment?: Database['public']['Enums']['payment_method']
          p_discount?: number
          p_client?: string
        }
        Returns: string
      }
      create_invoice_for_intervention: {
        Args: { p_intervention: string; p_labor?: Json }
        Returns: Json
      }
      current_org_id: { Args: Record<never, never>; Returns: string }
      peek_piece_ref: { Args: { p_cat: string }; Returns: string | null }
      login_email_for_username: { Args: { p_username: string }; Returns: string | null }
      has_perm: { Args: { p: string }; Returns: boolean }
      is_admin: { Args: Record<never, never>; Returns: boolean }
      mark_piece_sold: {
        Args: {
          p_channel?: Database['public']['Enums']['channel_key']
          p_piece: string
          p_prix?: number
          p_qty?: number
        }
        Returns: undefined
      }
      record_marketplace_sale: {
        Args: {
          p_piece: string
          p_channel: Database['public']['Enums']['channel_key']
          p_prix?: number | null
          p_external_order_id?: string | null
          p_external_line_item_id?: string | null
          p_buyer_name?: string
          p_buyer_address?: string
          p_buyer_contact?: string
          p_qty?: number
          p_paid?: boolean
          p_notes?: string
        }
        Returns: string
      }
      search_supplier_catalog: {
        Args: { p_q: string; p_limit?: number }
        Returns: {
          id: string
          supplier_id: string
          supplier_name: string
          search_url: string
          ref: string
          ean: string
          label: string
          family: string
          price_public: number | null
          price_net: number | null
          discount: number | null
          match: string
        }[]
      }
      supplier_catalog_counts: {
        Args: Record<never, never>
        Returns: { supplier_id: string; n: number }[]
      }
      remove_intervention_part: { Args: { p_part: string }; Returns: undefined }
      receive_stock: {
        Args: { p_piece: string; p_qty: number; p_unit_cost?: number | null; p_doc_ref?: string; p_supplier?: string | null }
        Returns: number
      }
      supplier_return_add: {
        Args: {
          p_supplier?: string | null
          p_return?: string | null
          p_piece?: string | null
          p_qty?: number
          p_reason?: string
          p_reason_note?: string
          p_unit_cost?: number | null
          p_purchase_doc?: string | null
          p_ref?: string | null
          p_name?: string | null
        }
        Returns: Json
      }
      supplier_return_remove_line: { Args: { p_line: string }; Returns: undefined }
      supplier_return_cancel: { Args: { p_return: string }; Returns: undefined }
      supplier_return_scan: { Args: { p_return: string; p_code: string; p_qty?: number }; Returns: Json }
      supplier_return_handover: {
        Args: { p_return: string; p_receiver_name?: string; p_rma?: string; p_proof_path?: string }
        Returns: undefined
      }
      supplier_return_update: {
        Args: { p_return: string; p_notes?: string | null; p_rma?: string | null; p_receiver_name?: string | null; p_proof_path?: string | null }
        Returns: undefined
      }
      supplier_return_refuse_line: {
        Args: { p_line: string; p_qty: number; p_outcome: string; p_note?: string }
        Returns: undefined
      }
      supplier_return_settle: {
        Args: {
          p_return: string
          p_kind: string
          p_amount: number | null
          p_number?: string
          p_date?: string
          p_invoice?: string
          p_payment?: Database['public']['Enums']['payment_method'] | null
        }
        Returns: undefined
      }
      supplier_return_reopen: { Args: { p_return: string }; Returns: undefined }
      customer_return_create: {
        Args: {
          p_sale: string
          p_kind: string
          p_lines: Json
          p_refund?: number | null
          p_payment?: Database['public']['Enums']['payment_method'] | null
          p_notes?: string
          p_override_reason?: string
        }
        Returns: Json
      }
      customer_return_resolve: { Args: { p_line: string; p_outcome: string; p_supplier?: string | null }; Returns: undefined }
      customer_return_cancel: { Args: { p_return: string; p_reason: string }; Returns: undefined }
      can_manage_workshop: { Args: Record<PropertyKey, never>; Returns: boolean }
      can_override_workshop: { Args: Record<PropertyKey, never>; Returns: boolean }
      intervention_part_add: {
        Args: { p_intervention: string; p_piece: string | null; p_qty: number; p_prix?: number | null; p_ref?: string; p_name?: string; p_supplier?: string | null }
        Returns: string
      }
      intervention_part_set_qty: { Args: { p_part: string; p_qty: number }; Returns: undefined }
      intervention_part_set_price: { Args: { p_part: string; p_prix: number }; Returns: undefined }
      intervention_part_remove: { Args: { p_part: string }; Returns: undefined }
      intervention_part_use: { Args: { p_part: string; p_delta: number }; Returns: undefined }
      intervention_part_receive: { Args: { p_part: string; p_qty: number; p_unit_cost?: number | null }; Returns: undefined }
      intervention_part_order: { Args: { p_part: string; p_ordered: boolean }; Returns: undefined }
      intervention_reserve: { Args: { p_intervention: string }; Returns: number }
      intervention_pay: {
        Args: { p_intervention: string; p_amount: number; p_payment: Database['public']['Enums']['payment_method']; p_note?: string }
        Returns: number
      }
      intervention_accept: {
        Args: { p_intervention: string; p_deposit?: number; p_payment?: Database['public']['Enums']['payment_method'] | null }
        Returns: Json
      }
      intervention_close: { Args: { p_intervention: string; p_unused?: string }; Returns: undefined }
      intervention_cancel: { Args: { p_intervention: string; p_reason: string }; Returns: undefined }
      intervention_reopen: { Args: { p_intervention: string }; Returns: undefined }
    }
    Enums: {
      barcode_format: 'CODE128' | 'CODE39'
      channel_integration: 'api' | 'connector' | 'manual'
      channel_key: 'leboncoin' | 'ebay' | 'ovoko' | 'autre' | 'allegro' | 'facebook' | 'lacentrale' | 'rakuten' | 'cdiscount' | 'paruvendu'
      intervention_status: 'devis' | 'todo' | 'in_progress' | 'done' | 'annule'
      invoice_status: 'brouillon' | 'envoye' | 'paye' | 'annule'
      invoice_type: 'devis' | 'facture' | 'avoir'
      order_payment_status: 'pending' | 'paid' | 'refunded'
      order_shipping_status: 'to_ship' | 'shipped' | 'delivered' | 'cancelled'
      movement_type:
        | 'ajout'
        | 'vente-comptoir'
        | 'sortie-chantier'
        | 'reservation-atelier'
        | 'reservation-atelier-annulee'
        | 'retour-chantier'
        | 'vente-marketplace'
        | 'ajustement'
        | 'archivage'
        | 'retour-fournisseur'
        | 'retour-fournisseur-annule'
        | 'retour-client'
        | 'retour-client-annule'
      payment_method: 'especes' | 'carte' | 'virement' | 'cheque'
      piece_state: 'Neuf' | 'Bon état' | 'Très bon état' | 'État moyen' | 'Pour pièces'
      publication_status: 'draft' | 'published' | 'sold' | 'error' | 'delisted'
      user_role: 'admin' | 'user'
    }
    CompositeTypes: Record<never, never>
  }
}
