import { NextResponse } from "next/server";
import { getShippingV2AccessContextForSession } from "@/lib/shipping-v2/airtable";
import { requireShippingV2Session } from "@/lib/shipping-v2/auth";
import { shopifyDisponible } from "@/lib/shopify/config";
import { estadoShopifyParaFicha } from "@/lib/shopify/vinculos-servidor";

export const dynamic = "force-dynamic";

// Indicador en vivo de la tarjeta "Publicaciones" de la ficha (30-nov-2026).
// Solo personal interno (la tarjeta es de Administrador y Staff).
export async function GET(request: Request) {
  const { response, session } = await requireShippingV2Session();
  if (response) return response;
  const access = await getShippingV2AccessContextForSession(session);
  if (!access.isAdmin) return NextResponse.json({ success: false, error: "Sin permiso." }, { status: 403 });
  if (!shopifyDisponible()) return NextResponse.json({ success: false, error: "Shopify no está configurado." }, { status: 503 });
  const url = new URL(request.url);
  const productoId = url.searchParams.get("productoId") ?? "";
  if (!/^gid:\/\/shopify\/Product\/\d+$/.test(productoId)) return NextResponse.json({ success: false, error: "Producto no válido." }, { status: 400 });
  const varianteIds = (url.searchParams.get("varianteIds") ?? "").split(",").filter((v) => /^gid:\/\/shopify\/ProductVariant\/\d+$/.test(v)).slice(0, 100);
  try {
    return NextResponse.json({ success: true, data: await estadoShopifyParaFicha(productoId, varianteIds) });
  } catch (error) {
    console.error("Error al leer el estado en Shopify:", error instanceof Error ? error.message : error);
    return NextResponse.json({ success: false, error: "No se pudo leer Shopify." }, { status: 502 });
  }
}
