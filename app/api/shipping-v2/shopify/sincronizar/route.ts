import { NextResponse } from "next/server";
import { canShippingV2, getShippingV2AccessContextForSession } from "@/lib/shipping-v2/airtable";
import { getShippingV2SessionName, requireShippingV2Session } from "@/lib/shipping-v2/auth";
import { shopifyDisponible } from "@/lib/shopify/config";
import { ajustesShopify, cambiarSincronizacionAutomatica, diferenciasShopify, sincronizarSkusShopify } from "@/lib/shopify/sincronizacion-servidor";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

// Shopify etapa 2 (30-nov-2026): precio y stock del portal → Shopify.
// GET: diferencias (no escribe). POST aplicar: un SKU (quien publica) o varios
// (solo Administrador). POST automatica: encender/apagar (solo Administrador).

type Acceso =
  | { response: NextResponse; actor?: undefined; esAdministrador?: undefined }
  | { response?: undefined; actor: string; esAdministrador: boolean };

async function acceso(): Promise<Acceso> {
  const { response, session } = await requireShippingV2Session();
  if (response) return { response };
  const access = await getShippingV2AccessContextForSession(session);
  const puede = access.isAdmin && (canShippingV2(access, "canUseRecepcion") || canShippingV2(access, "canEditItems"));
  if (!puede) return { response: NextResponse.json({ success: false, error: "No tienes permiso para sincronizar con Shopify." }, { status: 403 }) };
  if (!shopifyDisponible()) return { response: NextResponse.json({ success: false, error: "Shopify no está configurado en el servidor." }, { status: 503 }) };
  return { actor: getShippingV2SessionName(session), esAdministrador: access.isSiteAdmin === true };
}

const soloAdmin = () => NextResponse.json({ success: false, error: "Solo un Administrador puede hacer esto." }, { status: 403 });

export async function GET(request: Request) {
  const a = await acceso();
  if (a.response) return a.response;
  try {
    const url = new URL(request.url);
    const skus = url.searchParams.get("skus")?.split(",").filter(Boolean).slice(0, 50);
    const [planes, ajustes] = await Promise.all([diferenciasShopify({ skus, fresco: url.searchParams.get("fresco") === "1" }), ajustesShopify()]);
    return NextResponse.json({ success: true, data: { planes, ajustes, esAdministrador: a.esAdministrador } });
  } catch (error) {
    console.error("Error al revisar la sincronización con Shopify:", error instanceof Error ? error.message : error);
    return NextResponse.json({ success: false, error: error instanceof Error ? error.message : "Error inesperado" }, { status: 502 });
  }
}

export async function POST(request: Request) {
  const a = await acceso();
  if (a.response) return a.response;
  try {
    const body = await request.json().catch(() => ({}));
    if (body.accion === "automatica") {
      if (!a.esAdministrador) return soloAdmin();
      return NextResponse.json({ success: true, data: { ajustes: await cambiarSincronizacionAutomatica(body.encendida === true, a.actor) } });
    }
    const skus: string[] = (Array.isArray(body.skus) ? body.skus : [body.sku]).map((s: unknown) => String(s ?? "").trim()).filter(Boolean).slice(0, 10);
    if (!skus.length) throw new Error("Falta el SKU.");
    if (skus.length > 1 && !a.esAdministrador) return soloAdmin();
    const resultados = await sincronizarSkusShopify(skus, { por: a.actor, origen: skus.length > 1 ? "pantalla" : "ficha" });
    return NextResponse.json({ success: true, data: { resultados } });
  } catch (error) {
    console.error("Error al sincronizar con Shopify:", error instanceof Error ? error.message : error);
    return NextResponse.json({ success: false, error: error instanceof Error ? error.message : "Error inesperado" }, { status: 400 });
  }
}
