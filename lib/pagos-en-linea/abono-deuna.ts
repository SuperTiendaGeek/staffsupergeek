// Fase 2 DeUna (dueño, 2-dic-2026): "un pago DeUna = un solo abono", también
// cuando lo registra un empleado en «Registrar pago» (orden u operación).
//
// Reglas del dueño:
//   · DeUna se ELIGE de la lista de pagos recibidos; el monto del pago elegido
//     queda fijo (si el cliente pagó de más, lo que sobra pasa a saldo a favor
//     con el botón de siempre; si pagó de menos, es un abono parcial).
//   · Escribir el número a mano: solo Staff y Administradores, cuando DeUna
//     tarda en avisar y el cliente muestra el pago. Debe ser el «Nro. de
//     transacción» de 12 dígitos del comprobante DeUna (así el aviso que llega
//     después lo reconoce y no se cuenta dos veces).
//   · Los técnicos no registran pagos DeUna.
//   · Transferencias y demás métodos: sin cambios (número libre).
//
// Puro: el servidor (servidor.ts → registrarAbonoDeUna) trae los datos y toma
// la "reserva" del pago (una-vez.ts) para que dos pantallas a la vez no lo
// registren dos veces. Prueba: __tests__/abono-deuna.test.ts.

import { isAdministratorRole, isProviderRole, isTechnicianRole } from "@/lib/apps";
import type { Ambiente, EstadoPago } from "./reglas";

/** «Nro. de transacción» del comprobante DeUna: 12 dígitos (p. ej. 294413539315). */
export const NUMERO_DEUNA_REGEX = /^\d{12}$/;

/** Quita espacios (el comprobante a veces se copia con espacios). */
export function normalizarNumeroDeUna(s: string | null | undefined): string {
  return String(s ?? "").replace(/\s+/g, "");
}

export function esNumeroDeUna(s: string | null | undefined): boolean {
  return NUMERO_DEUNA_REGEX.test(normalizarNumeroDeUna(s));
}

/** Staff y Administradores (los mismos que ven "Pagos recibidos"); nunca técnicos ni proveedores. */
export function puedeRegistrarDeUna(rol: string | undefined): boolean {
  if (!rol || isProviderRole(rol)) return false;
  return isAdministratorRole(rol) || !isTechnicianRole(rol);
}

export type PagoRecibidoDeUna = {
  codigo: string;
  estado: EstadoPago;
  monto: number;
  ambiente: Ambiente;
  /** "OR000593" / "OP-2026-000152" o "" si aún no tiene cuenta. */
  cuenta: string;
};

export type DecisionAbonoDeUna =
  | { ok: true; numero: string; /** Pago "Por asignar" que este abono toma (o null si el aviso aún no llegó). */ tomar: PagoRecibidoDeUna | null; ambiente: Ambiente }
  | { ok: false; status: number; error: string };

const usd = (n: number) => `$${(Math.round(n * 100) / 100).toFixed(2)}`;
const abo = (n: number) => `ABO-${String(n).padStart(6, "0")}`;

export function decidirAbonoDeUna(input: {
  rol: string | undefined;
  numero: string;
  monto: number;
  /** ¿La orden u operación está marcada «Es prueba»? */
  esPrueba: boolean;
  /** Pagos DeUna recibidos con ese N.º de transferencia (tabla "Pagos en línea"). */
  pagos: PagoRecibidoDeUna[];
  /** Abonos DeUna vigentes (no anulados) con ese mismo número. */
  abonos: Array<{ idAbono: number }>;
}): DecisionAbonoDeUna {
  if (!puedeRegistrarDeUna(input.rol)) {
    return { ok: false, status: 403, error: "Los pagos DeUna los registra el personal de Staff o Administración." };
  }
  const numero = normalizarNumeroDeUna(input.numero);
  if (!NUMERO_DEUNA_REGEX.test(numero)) {
    return { ok: false, status: 400, error: "El número DeUna tiene 12 dígitos: es el «Nro. de transacción» del comprobante de DeUna (ej. 294413539315). Mejor elige el pago de la lista." };
  }
  if (input.abonos.length) {
    return { ok: false, status: 409, error: `Ese pago DeUna ya está registrado (${abo(input.abonos[0].idAbono)}). No se puede registrar dos veces.` };
  }
  const ambiente: Ambiente = input.esPrueba ? "Prueba" : "Producción";
  const pago = input.pagos[0] ?? null;
  if (!pago) return { ok: true, numero, tomar: null, ambiente }; // el aviso aún no llegó: lo reconocerá al llegar

  if ((pago.ambiente === "Prueba") !== input.esPrueba) {
    return { ok: false, status: 409, error: pago.ambiente === "Prueba"
      ? "Es un pago de pruebas (QA): solo se registra en una orden u operación marcada «Es prueba»."
      : "Esta cuenta está marcada «Es prueba»: un pago real no se registra aquí." };
  }
  if (pago.estado !== "Por asignar") {
    const donde = pago.cuenta ? ` en ${pago.cuenta}` : "";
    const txt = pago.estado === "No corresponde"
      ? `Ese pago DeUna (${pago.codigo}) se marcó «No corresponde» en Pagos recibidos: pide a un Administrador que lo revise.`
      : `Ese pago DeUna ya es de otra cuenta${donde} (${pago.codigo}). No se puede registrar dos veces.`;
    return { ok: false, status: 409, error: txt };
  }
  if (Math.abs(pago.monto - input.monto) > 0.009) {
    return { ok: false, status: 409, error: `Ese pago DeUna es de ${usd(pago.monto)}: el abono debe ser por ese monto (si sobra, pásalo a saldo a favor).` };
  }
  return { ok: true, numero, tomar: pago, ambiente };
}

// ─── Fase 3 (dueño, 2-dic-2026): DeUna en documentos ─────────────────────────
// Factura y recibo de mostrador, venta adicional y reservas: mismas reglas que
// «Registrar pago». El monto de la línea DeUna = el del pago (el sobrante a
// saldo a favor llega en la fase 3b). Un pago ya usado en otro documento
// (reserva "hecho" con doc:<documento>) no se vuelve a usar.

export type LineaDeUnaDocumento = { numero: string; monto: number };

/** Mismo número dos veces en un documento → error (pura). */
export function numeroRepetido(lineas: LineaDeUnaDocumento[]): string | null {
  const vistos = new Set<string>();
  for (const l of lineas) {
    const n = normalizarNumeroDeUna(l.numero);
    if (vistos.has(n)) return n;
    vistos.add(n);
  }
  return null;
}

export function decidirPagoDeUnaEnDocumento(input: {
  rol: string | undefined;
  numero: string;
  monto: number;
  pagos: PagoRecibidoDeUna[];
  abonos: Array<{ idAbono: number }>;
  /** Documento que ya usó este pago (o null). */
  documento: string | null;
}): DecisionAbonoDeUna {
  if (input.documento && puedeRegistrarDeUna(input.rol) && NUMERO_DEUNA_REGEX.test(normalizarNumeroDeUna(input.numero))) {
    return { ok: false, status: 409, error: `Ese pago DeUna ya es de ${input.documento}. No se puede usar dos veces.` };
  }
  const pago = input.pagos[0];
  if (pago && pago.estado === "Por asignar" && Math.abs(pago.monto - input.monto) > 0.009 && puedeRegistrarDeUna(input.rol) && !input.abonos.length) {
    return { ok: false, status: 409, error: pago.monto > input.monto
      ? `Ese pago DeUna es de ${usd(pago.monto)}: cobra ese monto con DeUna (el sobrante a saldo a favor aún no está disponible).`
      : `Ese pago DeUna es de ${usd(pago.monto)}: cobra ${usd(pago.monto)} con DeUna y el resto con otro método.` };
  }
  return decidirAbonoDeUna({ ...input, esPrueba: false });
}

/**
 * Fila de cobro con un pago DeUna ELEGIDO de la lista: su monto es el del pago
 * y nada lo cambia (ni "el cobro sigue al total de la venta"). Corrección
 * 2-dic: el formulario pisaba $1 con $8 al cambiar el precio.
 */
export function montoFijoDeUna(p: { metodoPago: string; referencia: string; deunaManual?: boolean }): boolean {
  return p.metodoPago === "DeUna" && !p.deunaManual && !!p.referencia.trim();
}

/**
 * Fase 3b: qué hacer con un ingreso de un documento anulado.
 * "liberar" = pago DeUna aún sin acreditar → su ingreso se anula y el pago vuelve a «Por asignar».
 * "revision" = ya acreditado → reverso de siempre y el pago queda «En revisión».
 * "ignorar" = no es un pago DeUna → reverso de siempre.
 */
export function accionAnulacionDeUna(mov: { metodo?: string; transaccionId?: string; estado: string }): "liberar" | "revision" | "ignorar" {
  if (mov.metodo !== "DeUna" || !NUMERO_DEUNA_REGEX.test(normalizarNumeroDeUna(mov.transaccionId))) return "ignorar";
  return mov.estado === "Pendiente" ? "liberar" : "revision";
}

// ─── Fase 3b-3 (dueño, 2-dic-2026): sobrante de un pago DeUna → saldo a favor ─
// Factura y recibo de mostrador. Ej.: la venta es $48 y el cliente pagó $50
// por el QR impreso: el documento cobra $48 con DeUna y los $2 pasan a su
// saldo a favor (exige cliente con cédula, no Consumidor Final).

type CobroLinea = { metodoPago?: string | null; total: number; referencia?: string | null };
const r2c = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100;

export function cobrosConSobranteDeUna<T extends CobroLinea>(pagos: readonly T[], total: number, clienteConCedula: boolean): {
  /** Los pagos que van al documento (la línea DeUna recortada en el sobrante). */
  pagos: T[];
  sobrante: { monto: number; numero: string } | null;
  error: string | null;
} {
  const lista = [...pagos];
  const exceso = r2c(lista.reduce((s, p) => s + (p.total || 0), 0) - total);
  if (exceso <= 0.009) return { pagos: lista, sobrante: null, error: null };
  // La última línea DeUna con número de 12 dígitos que alcance a cubrir el sobrante.
  let k = -1;
  for (let i = lista.length - 1; i >= 0; i--) {
    const p = lista[i];
    if (p.metodoPago === "DeUna" && NUMERO_DEUNA_REGEX.test(normalizarNumeroDeUna(p.referencia)) && p.total >= exceso - 0.009) { k = i; break; }
  }
  if (k < 0) return { pagos: lista, sobrante: null, error: null }; // no es un sobrante DeUna: lo valida el cuadre de siempre
  if (!clienteConCedula) {
    return { pagos: lista, sobrante: null, error: `Sobran ${usd(exceso)} del pago DeUna: elige el cliente (con cédula) para dejarlos como saldo a favor.` };
  }
  const linea = lista[k];
  const resto = r2c(linea.total - exceso);
  const recortados = resto > 0.009 ? lista.map((p, i) => (i === k ? { ...p, total: resto } : p)) : lista.filter((_, i) => i !== k);
  return { pagos: recortados, sobrante: { monto: exceso, numero: normalizarNumeroDeUna(linea.referencia) }, error: null };
}
