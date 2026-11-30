import { redirect } from "next/navigation";
import { ShippingV2Pestanas } from "@/components/shipping-v2/ShippingV2Pestanas";
import { StaffAppShell } from "@/components/staff/StaffAppShell";
import { StaffBadge, StaffPageHeader } from "@/components/staff/StaffDesignSystem";
import { getShippingV2AccessContextForSession } from "@/lib/shipping-v2/airtable";
import { requirePantallaVisible } from "@/lib/permissions/pantallas";
import { getSessionFromCookie } from "@/lib/session";
import { shopifyDisponible } from "@/lib/shopify/config";
import { PantallaShopify } from "./PantallaShopify";

export const dynamic = "force-dynamic";

// Anuncios → Shopify (30-nov-2026): vincular cada producto de Shopify con su
// SKU del portal y dejar en Shopify el SKU real. Mismo acceso que "Anuncios".

type Props = { searchParams: Promise<{ buscar?: string; ver?: string }> };

export default async function VinculosShopifyPage({ searchParams }: Props) {
  const session = await getSessionFromCookie();
  requirePantallaVisible(session?.user.pantallasRestringidas ?? {}, "shipping-v2", "anuncios");
  const access = await getShippingV2AccessContextForSession(session);
  if (!access.isAdmin || !(access.permissions.canUseRecepcion || access.permissions.canEditItems)) redirect("/shipping-v2");
  const { buscar, ver } = await searchParams;

  return (
    <StaffAppShell activeHref="/shipping-v2/items" sectionLabel="Shipping V2">
      <div className="w-full max-w-none space-y-3">
        <ShippingV2Pestanas />
        <StaffPageHeader eyebrow={<StaffBadge tone="lime">SHIPPING V2</StaffBadge>} title="Anuncios · Shopify" density="compact" />
        {shopifyDisponible() ? (
          <PantallaShopify
            buscarInicial={String(buscar ?? "").slice(0, 80)}
            vistaInicial={ver === "sincronizar" ? "sincronizar" : "vincular"}
            esAdministrador={access.isSiteAdmin === true}
          />
        ) : (
          <section className="rounded-xl border border-orange-300/25 bg-orange-300/10 p-4 text-sm text-orange-100">Shopify no está configurado en el servidor.</section>
        )}
      </div>
    </StaffAppShell>
  );
}
