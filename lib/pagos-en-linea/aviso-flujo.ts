// Recorrido del aviso de DeUna (webhook) — PURO, con dependencias inyectadas
// para poder probarlo (corrección del 1-dic-2026; Codex).
//
// Fallo encontrado en la primera prueba real de QA (OR000586, PL-000014):
//   1. el aviso consultaba a DeUna y obtenía el pago APROBADO;
//   2. luego volvía a consultar el MISMO pago → DeUna respondió 429;
//   3. ese error se tragaba y el aviso respondía "procesado"… con 0 abonos.
// Ahora:
//   · UNA sola consulta: la respuesta verificada se reutiliza para aplicar
//     (con TODAS las validaciones: monto, moneda, caja, referencia, ID);
//   · "procesado" SOLO si el pago terminó registrado (Aplicado) o en revisión;
//     si quedó a medias (429, Airtable caído, otro proceso registrándolo…) se
//     lanza ReintentarLuego → el receptor responde 503 y DeUna reintenta
//     (además la revisión automática lo recoge). Nunca una respuesta falsa.
//   · el "un solo abono" sigue en el motor (reserva en Blob): repetir el aviso
//     no duplica nada.
// Prueba en __tests__/aviso-flujo.test.ts.

import { ReintentarLuego, type AvisoDeUna, type InfoDeUna } from "./deuna-reglas";
import { CODIGO_PAGO_REGEX, type Ambiente, type EstadoPago, type Pasarela } from "./reglas";

export type ResultadoAviso = "procesado" | "por_asignar" | "ya_registrado" | "ignorado";

export type IntentoDelAviso = { codigo: string; pasarela: Pasarela; ambiente: Ambiente; conDestino: boolean };

export type DepsAviso = {
  ambiente: Ambiente;
  /** /payment/info por ID de DeUna (puede lanzar ReintentarLuego por 429). */
  consultar(idTransaccion: string): Promise<InfoDeUna>;
  /** El intento al que pertenece el pago: por nuestra referencia PL o por el ID guardado. */
  buscarIntento(referenciaPL: string | null, idTransaccion: string): Promise<IntentoDelAviso | null>;
  /** Aplica el pago con la respuesta YA verificada (sin volver a consultar). Devuelve el estado final. */
  aplicarConInfo(codigo: string, info: InfoDeUna): Promise<EstadoPago>;
  /** Fase 4 (3-dic): cobro DeUna de un documento (sin orden ni pedido): queda «Por asignar» para ese documento. */
  aprobarSinDestino(codigo: string, info: InfoDeUna): Promise<EstadoPago>;
  /** Pago sin nuestra referencia (QR impreso): a la bandeja. */
  registrarSinReferencia(info: InfoDeUna): Promise<ResultadoAviso>;
};

/** Estados con los que el aviso ya cumplió (no hay nada más que hacer). */
const CUMPLIDO: ReadonlySet<EstadoPago> = new Set(["Aplicado", "En revisión", "Rechazado", "No corresponde", "Por asignar"]);

export async function flujoAviso(aviso: AvisoDeUna, deps: DepsAviso): Promise<ResultadoAviso> {
  const info = await deps.consultar(aviso.idTransaccion);
  if (info.status === "PENDING") throw new ReintentarLuego("DeUna aún figura pendiente.");
  if (info.status !== "APPROVED") return "ignorado";

  const ref = info.internalTransactionReference || aviso.referencia;
  const intento = await deps.buscarIntento(CODIGO_PAGO_REGEX.test(ref) ? ref : null, info.transactionId || aviso.idTransaccion);
  if (intento && intento.pasarela === "DeUna") {
    // Un aviso de un ambiente nunca toca un cobro del otro.
    if (intento.ambiente !== deps.ambiente) return "ignorado";
    if (!intento.conDestino) {
      const estado = await deps.aprobarSinDestino(intento.codigo, info);
      if (CUMPLIDO.has(estado)) return "procesado";
      throw new ReintentarLuego(`El pago ${intento.codigo} quedó "${estado}": todavía no se registró.`);
    } // ya está en la bandeja
    const estado = await deps.aplicarConInfo(intento.codigo, info);
    if (CUMPLIDO.has(estado)) return "procesado";
    throw new ReintentarLuego(`El pago ${intento.codigo} quedó "${estado}": todavía no se registró.`);
  }
  return deps.registrarSinReferencia(info);
}
