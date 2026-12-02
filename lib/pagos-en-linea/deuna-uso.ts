import "server-only";

// Fase 3 (2-dic-2026): ¿en qué documento se usó un pago DeUna? Se lee la
// MISMA reserva de Vercel Blob que protege los abonos (una-vez.ts): cuando
// una factura, recibo o reserva usa el pago, la reserva queda "hecho" con
// abonoId = "doc:<documento>". Sin datos del cliente en el almacén.

import { claveReserva } from "./una-vez";
import { almacenBlob, huellaNumero } from "./una-vez-blob";

export const PREFIJO_DOC = "doc:";

/** Reserva de un pago DeUna real (los documentos solo usan pagos de producción). */
export const claveDeUnaProduccion = (numero: string) => claveReserva("DeUna", "Producción", numero, huellaNumero);

/** "Factura 001-002-000000680" si un documento ya usó este pago; null si no (o si el almacén no responde). */
export async function documentoDelPago(numero: string): Promise<string | null> {
  if (!numero) return null;
  const r = await almacenBlob.leer(claveDeUnaProduccion(numero)).catch(() => null);
  const a = r?.valor.estado === "hecho" ? r.valor.abonoId ?? "" : "";
  return a.startsWith(PREFIJO_DOC) ? a.slice(PREFIJO_DOC.length) : null;
}
