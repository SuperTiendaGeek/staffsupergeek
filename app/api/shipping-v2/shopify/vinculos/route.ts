import { NextResponse } from "next/server";
import { canShippingV2, getShippingV2AccessContextForSession } from "@/lib/shipping-v2/airtable";
import { getShippingV2SessionName, requireShippingV2Session } from "@/lib/shipping-v2/auth";
import { shopifyDisponible } from "@/lib/shopify/config";
import type { ShippingV2AccessContext } from "@/types/shipping-v2";
import { archivarEnShopify } from "@/lib/shopify/sincronizacion-servidor";
import { desvincularShopify, vincularShopify, vistaVinculosShopify } from "@/lib/shopify/vinculos-servidor";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

// Shopify ↔ portal (30-nov-2026): leer el emparejamiento, vincular y desvincular.
// Mismo permiso que el gestor de publicaciones (Administrador y Staff que publican).

type Acceso =
  | { response: NextResponse; actor?: undefined; access?: undefined }
  | { response?: undefined; actor: string; access: ShippingV2AccessContext };

async function acceso(): Promise<Acceso> {
  const { response, session } = await requireShippingV2Session();
  if (response) return { response };
  const access = await getShippingV2AccessContextForSession(session);
  const puede = access.isAdmin && (canShippingV2(access, "canUseRecepcion") || canShippingV2(access, "canEditItems"));
  if (!puede) return { response: NextResponse.json({ success: false, error: "No tienes permiso para vincular con Shopify." }, { status: 403 }) };
  if (!shopifyDisponible()) return { response: NextResponse.json({ success: false, error: "Shopify no está configurado en el servidor." }, { status: 503 }) };
  return { actor: getShippingV2SessionName(session), access };
}

export async function GET(request: Request) {
  const a = await acceso();
  if (a.response) return a.response;
  try {
    const fresco = new URL(request.url).searchParams.get("fresco") === "1";
    return NextResponse.json({ success: true, data: await vistaVinculosShopify({ fresco }) });
  } catch (error) {
    console.error("Error al leer los vínculos con Shopify:", error instanceof Error ? error.message : error);
    return NextResponse.json({ success: false, error: error instanceof Error ? error.message : "Error inesperado" }, { status: 502 });
  }
}

export async function POST(request: Request) {
  const a = await acceso();
  if (a.response) return a.response;
  try {
    const body = await request.json().catch(() => ({}));
    if (body.accion === "archivar") {
      if (!a.access.isSiteAdmin) return NextResponse.json({ success: false, error: "Solo un Administrador archiva en Shopify." }, { status: 403 });
      await archivarEnShopify(String(body.productoId ?? ""));
      return NextResponse.json({ success: true, data: { archivado: true } });
    }
    if (body.accion === "desvincular") {
      const publicacion = await desvincularShopify(String(body.publicacionId ?? ""), { actor: a.actor });
      return NextResponse.json({ success: true, data: { publicacion } });
    }
    const resultado = await vincularShopify(
      {
        sku: String(body.sku ?? ""),
        productoId: String(body.productoId ?? ""),
        varianteIds: (Array.isArray(body.varianteIds) ? body.varianteIds : [body.varianteId]).map((v: unknown) => String(v ?? "")).filter(Boolean).slice(0, 100),
      },
      { actor: a.actor, access: a.access }
    );
    return NextResponse.json({ success: true, data: resultado });
  } catch (error) {
    console.error("Error al vincular con Shopify:", error instanceof Error ? error.message : error);
    return NextResponse.json({ success: false, error: error instanceof Error ? error.message : "Error inesperado" }, { status: 400 });
  }
}
