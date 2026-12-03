import { NextResponse } from "next/server";
import { getSessionFromCookie } from "@/lib/session";
import { puedeRegistrarDeUna } from "@/lib/pagos-en-linea/abono-deuna";
import { abrirCobroQRDocumento, cancelarCobroQRDocumento, estadoCobroQRDocumento } from "@/lib/pagos-en-linea/servidor";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

// Fase 4 (maqueta 14, aprobada 3-dic-2026): «QR $X» en el cobro de un documento.
// POST {monto, detalle} → QR · GET ?codigo=&consultar=1 → ¿pagó? · DELETE ?codigo= → cancelar.
const NO_CACHE = { "Cache-Control": "no-store" };
const CODIGO = /^PL-\d{6,}$/;

async function sesion() {
  const s = await getSessionFromCookie();
  if (!s) return { error: NextResponse.json({ success: false, error: "No autenticado." }, { status: 401, headers: NO_CACHE }) };
  if (!puedeRegistrarDeUna(s.user.rol)) return { error: NextResponse.json({ success: false, error: "Los pagos DeUna los cobra Staff o Administración." }, { status: 403, headers: NO_CACHE }) };
  return { s };
}

export async function POST(request: Request) {
  const { s, error } = await sesion();
  if (error) return error;
  const b = (await request.json().catch(() => null)) as { monto?: unknown; detalle?: unknown } | null;
  const monto = Number(b?.monto);
  const detalle = typeof b?.detalle === "string" ? b.detalle : "";
  try {
    const r = await abrirCobroQRDocumento({ monto, detalle, rol: s!.user.rol, usuario: s!.user.nombre || s!.user.email || "Portal" });
    if (!r.ok) return NextResponse.json({ success: false, error: r.error }, { status: r.status, headers: NO_CACHE });
    return NextResponse.json({ success: true, data: r.cobro }, { headers: NO_CACHE });
  } catch (e) {
    console.error("[cobro QR documento]", e instanceof Error ? e.message : "error");
    return NextResponse.json({ success: false, error: "No se pudo pedir el QR. Intenta de nuevo." }, { status: 500, headers: NO_CACHE });
  }
}

export async function GET(request: Request) {
  const { error } = await sesion();
  if (error) return error;
  const u = new URL(request.url);
  const codigo = u.searchParams.get("codigo") ?? "";
  if (!CODIGO.test(codigo)) return NextResponse.json({ success: false, error: "Solicitud inválida." }, { status: 400, headers: NO_CACHE });
  try {
    const data = await estadoCobroQRDocumento(codigo, u.searchParams.get("consultar") === "1");
    if (!data) return NextResponse.json({ success: false, error: "Ese cobro no existe." }, { status: 404, headers: NO_CACHE });
    return NextResponse.json({ success: true, data }, { headers: NO_CACHE });
  } catch (e) {
    console.error("[cobro QR documento] estado:", e instanceof Error ? e.message : "error");
    return NextResponse.json({ success: false, error: "No se pudo revisar el pago." }, { status: 500, headers: NO_CACHE });
  }
}

export async function DELETE(request: Request) {
  const { error } = await sesion();
  if (error) return error;
  const codigo = new URL(request.url).searchParams.get("codigo") ?? "";
  if (!CODIGO.test(codigo)) return NextResponse.json({ success: false, error: "Solicitud inválida." }, { status: 400, headers: NO_CACHE });
  await cancelarCobroQRDocumento(codigo).catch((e) => console.error("[cobro QR documento] cancelar:", e));
  return NextResponse.json({ success: true }, { headers: NO_CACHE });
}
