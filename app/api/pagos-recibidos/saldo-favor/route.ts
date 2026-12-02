import { NextResponse } from "next/server";
import { sesionBandeja } from "@/lib/pagos-en-linea/bandeja-servidor";
import { pasarPagoASaldoAFavor } from "@/lib/pagos-en-linea/servidor";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

// Fase 3b DeUna (maqueta 13): «Pasar a saldo a favor…» — solo Administradores.
const NO_CACHE = { "Cache-Control": "no-store" };

export async function POST(request: Request) {
  const s = await sesionBandeja(true);
  if (!s.ok) return NextResponse.json({ success: false, error: s.error }, { status: s.status, headers: NO_CACHE });
  const b = (await request.json().catch(() => null)) as { codigo?: unknown; cedula?: unknown } | null;
  const codigo = typeof b?.codigo === "string" ? b.codigo : "";
  const cedula = typeof b?.cedula === "string" ? b.cedula.slice(0, 20) : "";
  if (!/^PL-\d{6,}$/.test(codigo)) return NextResponse.json({ success: false, error: "Solicitud inválida." }, { status: 400, headers: NO_CACHE });
  try {
    const r = await pasarPagoASaldoAFavor({ codigo, cedula, usuario: s.usuario, rol: "Administrador" });
    if (!r.ok) return NextResponse.json({ success: false, error: r.error }, { status: r.status, headers: NO_CACHE });
    return NextResponse.json({ success: true, data: r }, { headers: NO_CACHE });
  } catch (e) {
    console.error("[pagos recibidos saldo a favor]", e);
    return NextResponse.json({ success: false, error: "No se pudo guardar. Intenta de nuevo." }, { status: 500, headers: NO_CACHE });
  }
}
