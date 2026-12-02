import "server-only";

// Fase 3b (dueño, 2-dic-2026): se anula una factura o un recibo cobrado con
// DeUna. El dinero sigue en DeUna: el pago vuelve a «Por asignar» (para la
// factura de reemplazo, otra cuenta o, si el cliente pide su dinero, «Pasar a
// saldo a favor» y «Devolver» por el 100 %). En Finanzas su ingreso se ANULA
// (no se inventa una "Devolución" que no ocurrió). Si ese ingreso ya se
// acreditó al banco, se deja el reverso de siempre y el pago queda «En
// revisión» para un Administrador.

import { anularMovimiento } from "@/lib/finanzas/movimientos";
import type { Movimiento } from "@/types/finanzas";
import { accionAnulacionDeUna, normalizarNumeroDeUna } from "./abono-deuna";
import { actualizarIntento, intentosPorAutorizacion } from "./airtable";
import { soltarReservaDelPago } from "./deuna-uso";
import { resumenPago } from "./reglas";

/**
 * Para cada ingreso de un documento anulado. true = el pago DeUna volvió a
 * «Por asignar» y su ingreso quedó anulado: NO se crea el egreso de reverso.
 * false = no es un pago DeUna (o ya se acreditó): sigue el reverso de siempre.
 */
export async function liberarPagoDeUnaPorAnulacion(mov: Movimiento, documento: string): Promise<boolean> {
  const accion = accionAnulacionDeUna(mov);
  if (accion === "ignorar") return false;
  const numero = normalizarNumeroDeUna(mov.transaccionId);
  const intento = (await intentosPorAutorizacion(numero)).find((i) => i.ambiente !== "Prueba") ?? null;

  // Dejó sobrante como saldo a favor (el ingreso es menor que el pago): lo decide un Administrador.
  if (accion === "revision" || (intento && Math.abs(intento.monto - mov.monto) > 0.009)) {
    if (intento) {
      await actualizarIntento(intento.id, {
        estado: "En revisión",
        detalle: accion === "revision"
          ? `${documento} anulado después de acreditar el pago: se registró su reverso en Finanzas; revisa qué hacer con el pago.`
          : `${documento} anulado; parte del pago quedó como saldo a favor: se registró su reverso en Finanzas; revisa qué hacer con el pago.`,
      }).catch((e) => console.error("[pagos en línea] anulación (acreditado):", documento, e));
    }
    return false;
  }

  await anularMovimiento(mov.id, `${documento} anulado: el pago DeUna vuelve a «Por asignar».`);
  await soltarReservaDelPago(numero);
  if (intento) {
    await actualizarIntento(intento.id, {
      estado: "Por asignar", limpiarDocumento: true,
      detalle: `${documento} anulado: el pago vuelve a «Por asignar».`,
      pago: resumenPago({ codigo: intento.codigo, cuenta: "Sin referencia", monto: intento.monto, pasarela: "DeUna", ambiente: intento.ambiente }),
    }).catch((e) => console.error("[pagos en línea] anulación → por asignar:", documento, e));
  }
  return true;
}
