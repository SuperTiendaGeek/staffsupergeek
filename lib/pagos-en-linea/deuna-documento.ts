import "server-only";

// Fase 3a (dueño, 2-dic-2026): pagos DeUna en factura y recibo de mostrador,
// venta adicional y reservas. Reglas puras en ./abono-deuna.ts
// (decidirPagoDeUnaEnDocumento). Antes de emitir se TOMA cada pago DeUna
// (la misma reserva de Blob que usan el aviso y «Registrar pago»): dos
// pantallas no pueden usar el mismo pago. Emitido → confirmar(documento):
// la reserva queda "hecho" con el documento y el pago "Por asignar" pasa a
// Aplicado con su Documento. Falló → liberar(): la reserva queda libre.

import { NUMERO_DEUNA_REGEX, decidirPagoDeUnaEnDocumento, normalizarNumeroDeUna, numeroRepetido } from "./abono-deuna";
import { actualizarIntento, intentosPorAutorizacion, type IntentoRegistro } from "./airtable";
import { documentoDelPago, claveDeUnaProduccion, PREFIJO_DOC } from "./deuna-uso";
import { MINUTOS_RESERVA_VENCIDA, type Reserva } from "./una-vez";
import { almacenBlob } from "./una-vez-blob";
import { resumenPago } from "./reglas";
import { abonosDeTransaccion } from "./servidor";

export type CobroDocumento = { metodoPago?: string | null; total: number; referencia?: string | null };

export type TomaDeUna =
  | { ok: true; confirmar: (documento: string) => Promise<void>; liberar: () => Promise<void> }
  | { ok: false; status: number; error: string };

const NADA: TomaDeUna = { ok: true, confirmar: async () => undefined, liberar: async () => undefined };
const r2 = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100;
const cuentaDe = (i: IntentoRegistro) => i.pago.split(" · ").find((t) => /^(OR\d+|OP-\d{4}-\d+)$/.test(t.trim()))?.trim() ?? i.documento;

type Tomado = { clave: string; etag: string | null; ficha: string; intento: IntentoRegistro | null };

/**
 * Toma los pagos DeUna de un documento ANTES de emitirlo. Sin líneas DeUna →
 * no hace nada. `produccion` = el documento es real (ambiente SRI "2"): en
 * pruebas del SRI no se toca ningún pago.
 */
export async function tomarPagosDeUna(input: { rol: string | undefined; usuario: string; cobros: CobroDocumento[]; produccion: boolean }): Promise<TomaDeUna> {
  const lineas = input.cobros
    .filter((c) => c.metodoPago === "DeUna")
    .map((c) => ({ numero: normalizarNumeroDeUna(c.referencia), monto: r2(c.total) }));
  if (!lineas.length || !input.produccion) return NADA;
  const rep = numeroRepetido(lineas);
  if (rep) return { ok: false, status: 400, error: `El pago DeUna ${rep} está dos veces en el cobro.` };

  const tomados: Tomado[] = [];
  const liberar = async () => {
    for (const t of tomados) {
      if (!t.etag) continue;
      // "en curso" con fecha antigua = libre: el próximo que llegue la retoma.
      await almacenBlob.reemplazar(t.clave, { codigo: "doc", ficha: t.ficha, estado: "en_curso", desde: "1970-01-01T00:00:00.000Z" }, t.etag).catch(() => undefined);
    }
  };
  const fallar = async (status: number, error: string): Promise<TomaDeUna> => { await liberar(); return { ok: false, status, error }; };

  for (const l of lineas) {
    const valido = NUMERO_DEUNA_REGEX.test(l.numero);
    const [pagos, abonos, documento] = valido
      ? await Promise.all([intentosPorAutorizacion(l.numero), abonosDeTransaccion(l.numero, "DeUna"), documentoDelPago(l.numero)])
      : [[] as IntentoRegistro[], [] as Array<{ idAbono: number }>, null];
    const d = decidirPagoDeUnaEnDocumento({
      rol: input.rol, numero: l.numero, monto: l.monto, abonos, documento,
      pagos: pagos.map((i) => ({ codigo: i.codigo, estado: i.estado, monto: i.monto, ambiente: i.ambiente, cuenta: cuentaDe(i) })),
    });
    if (!d.ok) return fallar(d.status, d.error);

    const clave = claveDeUnaProduccion(l.numero);
    const ficha = `doc:${Math.random().toString(36).slice(2)}:${Date.now()}`;
    const enCurso: Reserva = { codigo: "doc", ficha, estado: "en_curso", desde: new Date().toISOString() };
    let etag: string | null = null;
    try {
      const c = await almacenBlob.crear(clave, enCurso);
      if (c.estado === "creada") etag = c.etag;
      else {
        const actual = await almacenBlob.leer(clave);
        if (actual?.valor.estado === "hecho") return fallar(409, "Ese pago DeUna ya se registró en otra parte. No se puede usar dos veces.");
        const edad = actual ? (Date.now() - Date.parse(actual.valor.desde)) / 60_000 : Infinity;
        if (actual && edad < MINUTOS_RESERVA_VENCIDA) return fallar(409, "Ese pago DeUna se está usando ahora mismo en otra pantalla.");
        if (actual) {
          const r = await almacenBlob.reemplazar(clave, enCurso, actual.etag);
          if (r.estado === "cambio") return fallar(409, "Ese pago DeUna se está usando ahora mismo en otra pantalla.");
          etag = r.etag;
        }
      }
    } catch (e) {
      // Almacén caído: no se bloquea la caja (ya se revisó que el pago esté libre).
      console.error("[pagos en línea] reserva DeUna (documento):", e instanceof Error ? e.message : "error");
    }
    tomados.push({ clave, etag, ficha, intento: d.tomar ? pagos.find((i) => i.codigo === d.tomar!.codigo) ?? null : null });
  }

  return {
    ok: true,
    liberar,
    confirmar: async (doc: string) => {
      const ahora = new Date().toISOString();
      for (const t of tomados) {
        if (t.etag) {
          await almacenBlob.reemplazar(t.clave, { codigo: "doc", ficha: t.ficha, estado: "hecho", abonoId: `${PREFIJO_DOC}${doc}`, desde: ahora }, t.etag)
            .catch((e) => console.error("[pagos en línea] cerrar reserva DeUna:", doc, e));
        }
        if (t.intento) {
          await actualizarIntento(t.intento.id, {
            estado: "Aplicado", documento: doc, asignadoPor: input.usuario, asignadoEn: ahora,
            detalle: `Cobrado en ${doc}.`,
            pago: resumenPago({ codigo: t.intento.codigo, cuenta: doc, monto: t.intento.monto, pasarela: "DeUna", ambiente: t.intento.ambiente }),
          }).catch((e) => console.error("[pagos en línea] enlazar pago DeUna al documento:", doc, e));
        }
      }
    },
  };
}
