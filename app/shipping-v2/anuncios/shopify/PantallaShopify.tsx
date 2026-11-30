"use client";

// Anuncios → Shopify: dos vistas. "Vincular" (cada producto de Shopify con su
// SKU del portal) y "Sincronizar" (precio y stock del portal → Shopify).
// Cada vista se carga la primera vez que se abre y conserva su estado.

import { useState } from "react";
import { SincronizarShopify } from "./SincronizarShopify";
import { VinculosShopifyClient } from "./VinculosShopifyClient";

type Vista = "vincular" | "sincronizar";

export function PantallaShopify({ buscarInicial, vistaInicial, esAdministrador }: { buscarInicial: string; vistaInicial: Vista; esAdministrador: boolean }) {
  const [vista, setVista] = useState<Vista>(vistaInicial);
  const [abiertas, setAbiertas] = useState<Set<Vista>>(new Set([vistaInicial]));
  const abrir = (v: Vista) => { setVista(v); setAbiertas((s) => new Set(s).add(v)); };
  return (
    <div className="space-y-3">
      <div role="tablist" className="inline-flex overflow-hidden rounded-lg border border-[#3A3B35]">
        {(["vincular", "sincronizar"] as const).map((v, i) => (
          <button
            key={v}
            type="button"
            role="tab"
            aria-selected={vista === v}
            onClick={() => abrir(v)}
            className={`h-8 px-4 text-[13px] font-semibold ${i ? "border-l border-[#3A3B35]" : ""} ${vista === v ? "bg-[#EDEDE7] font-bold text-[#141510]" : "bg-[#151515] text-[#B4B5AC]"}`}
          >
            {v === "vincular" ? "Vincular" : "Sincronizar"}
          </button>
        ))}
      </div>
      {abiertas.has("vincular") ? <div hidden={vista !== "vincular"}><VinculosShopifyClient buscarInicial={buscarInicial} esAdministrador={esAdministrador} /></div> : null}
      {abiertas.has("sincronizar") ? <div hidden={vista !== "sincronizar"}><SincronizarShopify /></div> : null}
    </div>
  );
}
