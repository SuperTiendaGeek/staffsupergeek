import { NextResponse } from "next/server";
import { shopifyDisponible } from "@/lib/shopify/config";
import { sincronizacionAutomaticaShopify } from "@/lib/shopify/sincronizacion-servidor";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

// Shopify etapa 2 (30-nov-2026): pasada automática portal → Shopify (precio y
// stock). Solo hace algo si un Administrador encendió la sincronización
// automática en Anuncios → Shopify. Lo llama Vercel Cron (vercel.json) con
// `Authorization: Bearer $CRON_SECRET`; sin esa variable rechaza todo.
export async function GET(request: Request) {
  const secret = process.env.CRON_SECRET?.trim();
  if (!secret || request.headers.get("authorization") !== `Bearer ${secret}`) {
    return NextResponse.json({ error: "No autorizado" }, { status: 401 });
  }
  if (!shopifyDisponible()) return NextResponse.json({ success: true, resultado: { encendida: false, motivo: "sin configuración" } });
  try {
    return NextResponse.json({ success: true, resultado: await sincronizacionAutomaticaShopify() });
  } catch (error) {
    console.error("[cron/shopify-sincronizar]", error instanceof Error ? error.message : "error");
    return NextResponse.json({ success: false }, { status: 500 });
  }
}
