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
