// Pagos en línea (caja de cobro: PayPhone, luego DeUna) — reglas PURAS
// (punto 23 / 10D de la auditoría, 17-nov-2026). Sin Airtable ni React: se
// usan en el servidor y en la pantalla del cliente. Prueba en
// __tests__/reglas.test.ts.
//
// Decisiones del dueño (claude/Diseno_10D_Pagos_en_linea.md):
//   - El cliente paga el MISMO valor por transferencia que con tarjeta; SUPER
//     GEEK absorbe la comisión. El abono es el monto bruto.
//   - Finanzas recibe el neto exacto: PayPhone con tarjeta cobra 5 % + IVA 15 %
//     de esa comisión = 5,75 %, redondeado al centavo (ventas reales: $990 →
//     $56,93; $590 → $33,93). Con saldo PayPhone no hay comisión.
//   - El IVA del pago se declara como en las facturas: el precio incluye 15 %.
//   - El cliente puede pagar el anticipo o todo; con el pedido en camino o en
//     la tienda, lo que falta.
//   - Anti-duplicado (opción A): un mismo ID de transacción se aplica una sola
//     vez; si algo cambió mientras pagaba, el dinero se guarda y el personal
//     revisa ("En revisión"), nunca se confirma otra opción en silencio.

import { MINUTOS_VIGENCIA_DEUNA } from "./deuna-reglas";

export type Pasarela = "PayPhone" | "DeUna";
export type Ambiente = "Prueba" | "Producción";
export type EstadoPago = "Abierto" | "Aprobado" | "Aplicado" | "Rechazado" | "Vencido" | "En revisión" | "Por asignar" | "No corresponde";
export type ParaPago = "Confirmar" | "Todo" | "Lo que falta";
export type MedioPago = "Tarjeta de crédito" | "Tarjeta de débito" | "Saldo PayPhone" | "DeUna";
/** "Sin referencia": pago DeUna que llegó sin nuestro código (p. ej. el QR impreso del mostrador). */
export type OrigenPago = "Pedido" | "Orden" | "Enlace de pago" | "Sin referencia";

export const ESTADOS_PAGO: readonly EstadoPago[] = ["Abierto", "Aprobado", "Aplicado", "Rechazado", "Vencido", "En revisión", "Por asignar", "No corresponde"];
export const PARA_PAGO: readonly ParaPago[] = ["Confirmar", "Todo", "Lo que falta"];

/** La cajita de PayPhone vence a los 10 minutos de abrirse. */
export const MINUTOS_VIGENCIA_CAJITA = 10;
/** El precio incluye IVA 15 % (igual que las facturas). */
export const TASA_IVA = 0.15;

/**
 * Tarifa de cada pasarela y medio, en centésimas de punto porcentual
 * (575 = 5,75 %). PayPhone tarjeta = 5 % + IVA 15 % de la comisión.
 * DeUna (dueño, 18-nov): 2 % + IVA 15 % = 2,30 % por pago exitoso.
 * Más adelante se podrá editar desde Administrar → Pagos en línea.
 */
export const TARIFAS: Record<Pasarela, Record<MedioPago, number>> = {
  PayPhone: { "Tarjeta de crédito": 575, "Tarjeta de débito": 575, "Saldo PayPhone": 0, DeUna: 0 },
  DeUna: { "Tarjeta de crédito": 0, "Tarjeta de débito": 0, "Saldo PayPhone": 0, DeUna: 230 },
};

const r2 = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100;
export const aCentavos = (monto: number): number => Math.round((Number(monto) || 0) * 100 + Number.EPSILON);
export const deCentavos = (c: number): number => c / 100;
const usd = (n: number) => `$${r2(n).toFixed(2)}`;

/** PL-000001 (lo mismo que calcula la fórmula "Código" de Airtable). */
export function codigoPago(numero: number): string {
  return `PL-${String(Math.max(0, Math.trunc(numero))).padStart(6, "0")}`;
}
export const CODIGO_PAGO_REGEX = /^PL-\d{6,}$/;

// ─── ¿Cuánto se puede pagar? ────────────────────────────────────────────────

/** Lo mínimo que la caja necesita saber de la cuenta (sale de la vista del cliente). */
export type CuentaParaCobro = {
  /** Fase del enlace: por_pagar (eligió, falta pagar) · confirmado (en camino o en la tienda). */
  fase: string;
  pago: { total: number; pagado: number; paraConfirmar: number; faltaParaConfirmar: number; faltaTotal: number };
};

export type OpcionDePago = { para: ParaPago; monto: number };

/**
 * Lo que el cliente puede pagar en línea ahora. Ej. (Camila, $410):
 *   por pagar → [Confirmar $205, Todo $410]; con $100 o menos solo "Confirmar".
 *   confirmado con $205 pendientes → [Lo que falta $205].
 */
export function opcionesDePago(c: CuentaParaCobro): OpcionDePago[] {
  const p = c.pago;
  if (c.fase === "por_pagar") {
    const confirmar = r2(p.faltaParaConfirmar);
    const todo = r2(p.faltaTotal);
    if (!(confirmar > 0)) return [];
    const ops: OpcionDePago[] = [{ para: "Confirmar", monto: confirmar }];
    if (todo > confirmar + 0.009) ops.push({ para: "Todo", monto: todo });
    return ops;
  }
  if (c.fase === "confirmado") {
    const falta = r2(p.faltaTotal);
    return falta > 0 ? [{ para: "Lo que falta", monto: falta }] : [];
  }
  return [];
}

/** El monto que se cobra lo decide SIEMPRE el servidor con la cuenta del momento. */
export function montoACobrar(c: CuentaParaCobro, para: ParaPago): { ok: true; monto: number } | { ok: false; error: string } {
  const op = opcionesDePago(c).find((o) => o.para === para);
  if (!op) {
    if (c.fase === "confirmado" || c.fase === "por_pagar") return { ok: false, error: "No hay nada pendiente por pagar." };
    return { ok: false, error: "Este pedido no admite pagos en línea ahora." };
  }
  return { ok: true, monto: op.monto };
}

/**
 * "Dividir el pago entre tarjeta y DeUna" (maqueta 7a): la parte con tarjeta
 * va entre $1 y el total menos $1 (lo demás, con DeUna). Ej.: $105 → $1…$104.
 */
export function parteValida(parte: number, total: number): { ok: true; monto: number } | { ok: false; error: string } {
  const p = r2(Number(parte));
  const max = r2(total - 1);
  if (!Number.isFinite(p) || p < 1 || p > max) return { ok: false, error: `La parte con tarjeta debe estar entre $1 y ${usd(max)}.` };
  return { ok: true, monto: p };
}

/**
 * Fase 4b (dueño, 3-dic-2026): abono con QR DeUna desde «Registrar pago» en el
 * mostrador. El empleado decide cuánto abona el cliente: de $0,01 hasta lo
 * que falta (el enlace del cliente sigue con sus propias reglas).
 */
export function abonoMostradorValido(monto: number, falta: number): { ok: true; monto: number } | { ok: false; error: string } {
  const m = r2(Number(monto));
  const max = r2(falta);
  if (!Number.isFinite(m) || m < 0.01 || m > max + 0.009) return { ok: false, error: `El abono con DeUna debe estar entre $0.01 y ${usd(max)}.` };
  return { ok: true, monto: Math.min(m, max) };
}

// ─── Órdenes de reparación (maquetas 7a y 7b, dueño 17-nov) ─────────────────

/**
 * Lo que la caja necesita de una ORDEN. Regla del dueño: los repuestos
 * aprobados se pagan COMPLETOS para avanzar (con el medio o los medios que
 * quiera el cliente); la mano de obra se puede pagar después.
 */
export type CuentaOrdenParaCobro = {
  /** Entregada o enviada a reciclaje: ya no se cobra en línea. */
  cerrada: boolean;
  /** Saldo de la cuenta (calculadora única), nunca negativo. */
  porCobrar: number;
  /** Lo que falta para que todos los repuestos bajo pedido queden pagados. */
  faltaRepuestos: number;
};

/**
 * Ej. OR000507 (bisagras $30, tapa $15, cover $60, mano de obra $40):
 *   sin pagos → [Repuestos $105, Todo $145] ("Repuestos" viaja como "Confirmar");
 *   repuestos pagados → [Lo que falta $40]; sin repuestos por pedir → [Lo que falta].
 */
export function opcionesDePagoOrden(c: CuentaOrdenParaCobro): OpcionDePago[] {
  if (c.cerrada) return [];
  const todo = r2(Math.max(0, c.porCobrar));
  if (!(todo > 0.009)) return [];
  const repuestos = r2(Math.min(Math.max(0, c.faltaRepuestos), todo));
  if (repuestos > 0.009) {
    const ops: OpcionDePago[] = [{ para: "Confirmar", monto: repuestos }];
    if (todo > repuestos + 0.009) ops.push({ para: "Todo", monto: todo });
    return ops;
  }
  return [{ para: "Lo que falta", monto: todo }];
}

/** El monto de una opción, calculado por el servidor con la cuenta del momento. */
export function montoDeOpcion(opciones: readonly OpcionDePago[], para: ParaPago): { ok: true; monto: number } | { ok: false; error: string } {
  const op = opciones.find((o) => o.para === para);
  return op ? { ok: true, monto: op.monto } : { ok: false, error: "No hay nada pendiente por pagar." };
}

/**
 * Pago de una orden ya aprobado por la pasarela: el abono se registra siempre
 * (el dinero es real). En una orden no hay "elección" que pueda cambiar: el
 * dinero suma a la cuenta y las reglas de compra deciden qué se pide.
 */
export function decidirAplicacionOrden(input: { monto: number; cuenta: CuentaOrdenParaCobro }): DecisionAplicar {
  if (input.cuenta.cerrada) return { estado: "En revisión", motivo: "La orden ya estaba entregada al recibir el pago." };
  const falta = r2(Math.max(0, input.cuenta.porCobrar));
  if (r2(input.monto) > falta + 0.009) {
    return { estado: "En revisión", motivo: `Pagó ${usd(input.monto)} y solo faltaban ${usd(falta)} (${usd(input.monto - falta)} de más).` };
  }
  return { estado: "Aplicado", confirmar: false };
}

// ─── Desglose para la pasarela ──────────────────────────────────────────────

/**
 * Desglose en centavos (lo que pide la cajita): precio con IVA incluido.
 * $205 → base $178,26 + IVA $26,74. La suma siempre es exacta.
 */
export function desgloseIva(monto: number): { totalC: number; baseC: number; ivaC: number } {
  const totalC = aCentavos(monto);
  const baseC = Math.round(totalC / (1 + TASA_IVA));
  return { totalC, baseC, ivaC: totalC - baseC };
}

/** Tarifa de la pasarela y neto que llega a SGINGRESOS. */
export function tarifaYNeto(monto: number, pasarela: Pasarela, medio: MedioPago): { tarifa: number; neto: number } {
  const totalC = aCentavos(monto);
  const tarifaC = Math.round((totalC * (TARIFAS[pasarela]?.[medio] ?? 0)) / 10000);
  return { tarifa: deCentavos(tarifaC), neto: deCentavos(totalC - tarifaC) };
}

// ─── Lo que responde PayPhone ───────────────────────────────────────────────

/** Campos de la respuesta de "Confirm" que usamos (docs.payphone.app/cajita-de-pagos). */
export type RespuestaPayPhone = {
  statusCode?: number;
  transactionStatus?: string;
  transactionId?: number | string;
  clientTransactionId?: string;
  amount?: number;
  currency?: string;
  authorizationCode?: string;
  cardType?: string;
  cardBrand?: string;
  lastDigits?: string;
  bin?: string;
  message?: string | null;
};

/**
 * Medio con que pagó. Si no hay datos de tarjeta, pagó con saldo PayPhone.
 * Ante la duda se asume tarjeta (con comisión): así el neto propuesto nunca
 * es mayor a lo que de verdad llega.
 */
export function medioPayPhone(r: RespuestaPayPhone): MedioPago {
  const tipo = (r.cardType ?? "").toLowerCase();
  if (tipo === "debit") return "Tarjeta de débito";
  if (tipo === "credit") return "Tarjeta de crédito";
  const sinTarjeta = !(r.cardBrand ?? "").trim() && !(r.lastDigits ?? "").trim() && !(r.bin ?? "").trim();
  return sinTarjeta ? "Saldo PayPhone" : "Tarjeta de crédito";
}

/** "Visa ···· 4242" (nunca el número completo). Vacío si no pagó con tarjeta. */
export function tarjetaVisible(r: RespuestaPayPhone): string {
  const digitos = (r.lastDigits ?? "").replace(/\D/g, "").slice(-4);
  const marca = (r.cardBrand ?? "").trim();
  if (!digitos && !marca) return "";
  return [marca || "Tarjeta", digitos ? `···· ${digitos}` : ""].filter(Boolean).join(" ");
}

export type Intento = {
  codigo: string;
  monto: number;
  estado: EstadoPago;
  idTransaccion: string;
};

export type ResultadoConfirmacion =
  | { tipo: "aprobado"; idTransaccion: string; autorizacion: string; medio: MedioPago; tarjeta: string }
  | { tipo: "rechazado"; detalle: string }
  | { tipo: "sospechoso"; detalle: string }
  | { tipo: "desconocido"; detalle: string };

/**
 * ¿Qué nos dijo PayPhone del intento? No basta con "Approved": el código,
 * el monto y la moneda deben ser los que guardamos al abrir la cajita (la
 * cajita usa un token visible en el navegador; alguien podría pagar $1 con
 * nuestro código). Si no coinciden → "sospechoso": no se registra abono.
 */
export function evaluarConfirmacion(intento: Pick<Intento, "codigo" | "monto">, r: RespuestaPayPhone): ResultadoConfirmacion {
  const id = r.transactionId != null ? String(r.transactionId) : "";
  if (r.statusCode === 2 || (r.transactionStatus ?? "").toLowerCase() === "canceled") {
    return { tipo: "rechazado", detalle: r.message?.trim() || "Pago no aprobado." };
  }
  if (r.statusCode !== 3 || (r.transactionStatus ?? "").toLowerCase() !== "approved") {
    return { tipo: "desconocido", detalle: `Respuesta sin aprobación (statusCode ${r.statusCode ?? "—"}).` };
  }
  const problemas: string[] = [];
  if ((r.clientTransactionId ?? "") !== intento.codigo) problemas.push(`código ${r.clientTransactionId ?? "—"} ≠ ${intento.codigo}`);
  if (typeof r.amount !== "number" || r.amount !== aCentavos(intento.monto)) {
    problemas.push(`monto ${typeof r.amount === "number" ? usd(r.amount / 100) : "—"} ≠ ${usd(intento.monto)}`);
  }
  if (r.currency && r.currency.toUpperCase() !== "USD") problemas.push(`moneda ${r.currency}`);
  if (!id) problemas.push("sin ID de transacción");
  if (problemas.length) return { tipo: "sospechoso", detalle: `Aprobado por PayPhone pero no coincide: ${problemas.join("; ")}.` };
  return {
    tipo: "aprobado",
    idTransaccion: id,
    autorizacion: (r.authorizationCode ?? "").trim(),
    medio: medioPayPhone(r),
    tarjeta: tarjetaVisible(r),
  };
}

// ─── ¿Se aplica el pago? ────────────────────────────────────────────────────

/** Huella de la elección del cliente al abrir la cajita. */
export function huellaEleccion(e: { fecha: string; elegidas: readonly string[] } | null): string {
  if (!e) return "";
  return `${e.fecha}|${[...e.elegidas].sort().join(",")}`;
}

export type DecisionAplicar =
  | { estado: "Aplicado"; confirmar: boolean }
  | { estado: "En revisión"; motivo: string };

/**
 * El pago ya fue aprobado (y verificado): siempre se registra el abono, porque
 * el dinero es real. Lo que se decide es si sigue solo o lo revisa el personal.
 * Ej.: Camila pagó $205 por el LG, pero mientras pagaba el empleado cambió el
 * precio → su elección ya no vale → "En revisión" (no se confirma otra cosa).
 */
export function decidirAplicacion(input: {
  para: ParaPago;
  monto: number;
  /** Cuenta al momento de aplicar, ANTES de sumar este pago. */
  cuenta: CuentaParaCobro;
  eleccionAlPagar: string;
  eleccionAhora: string;
}): DecisionAplicar {
  const { cuenta } = input;
  if (cuenta.fase === "cancelado") return { estado: "En revisión", motivo: "El pedido estaba cancelado al recibir el pago." };
  if (cuenta.fase === "entregado") return { estado: "En revisión", motivo: "El pedido ya estaba entregado al recibir el pago." };
  const falta = r2(cuenta.pago.faltaTotal);
  if (r2(input.monto) > falta + 0.009) {
    return { estado: "En revisión", motivo: `Pagó ${usd(input.monto)} y solo faltaban ${usd(falta)} (${usd(input.monto - falta)} de más).` };
  }
  if (input.para === "Lo que falta") return { estado: "Aplicado", confirmar: false };
  // Confirmar / Todo: el pago se hizo sobre una elección concreta.
  if (cuenta.fase === "confirmado") {
    // Mientras pagaba, la tienda ya confirmó el pedido (p. ej. registró otra
    // transferencia): el dinero suma a la cuenta, sin decisiones nuevas.
    return { estado: "Aplicado", confirmar: false };
  }
  if (cuenta.fase !== "por_pagar") return { estado: "En revisión", motivo: "El pedido ya no esperaba este pago." };
  if (!input.eleccionAhora || input.eleccionAhora !== input.eleccionAlPagar) {
    return { estado: "En revisión", motivo: "La opción elegida cambió mientras el cliente pagaba." };
  }
  return { estado: "Aplicado", confirmar: true };
}

const DEC_CONFIRMA = "Se aplica y confirma el pedido.";
const DEC_APLICA = "Se aplica a la cuenta.";
const DEC_REVISION = "Revisión: ";

/** La decisión se guarda en "Detalle" ANTES del abono, para reintentar igual. */
export function textoDecision(d: DecisionAplicar): string {
  if (d.estado === "En revisión") return `${DEC_REVISION}${d.motivo}`;
  return d.confirmar ? DEC_CONFIRMA : DEC_APLICA;
}

export function leerDecision(detalle: string): DecisionAplicar | null {
  const t = (detalle ?? "").trim();
  if (t.startsWith(DEC_CONFIRMA)) return { estado: "Aplicado", confirmar: true };
  if (t.startsWith(DEC_APLICA)) return { estado: "Aplicado", confirmar: false };
  if (t.startsWith(DEC_REVISION)) return { estado: "En revisión", motivo: t.slice(DEC_REVISION.length) };
  return null;
}

// ─── Lo que ve el cliente ───────────────────────────────────────────────────

export type PagoVisible = {
  codigo: string;
  /** cajita abierta · esperando confirmación · aprobado · rechazado · en revisión */
  estado: "abierto" | "sin_respuesta" | "recibido" | "rechazado" | "revision" | "vencido";
  monto: number;
  tarjeta: string;
  fecha: string;
  autorizacion: string;
  /** Con qué se pagó (DeUna muestra su N.º de transferencia, no "aut."). */
  pasarela: Pasarela;
};

/** El intento que el cliente debe ver (el último que no sea una cajita abierta o vencida). */
export function pagoParaMostrar(
  intentos: ReadonlyArray<{ codigo: string; estado: EstadoPago; idTransaccion: string; creado: string; monto: number; tarjeta: string; confirmadoEn: string; autorizacion: string; pasarela?: Pasarela }>,
  ahora: Date = new Date(),
): PagoVisible | null {
  for (let k = intentos.length - 1; k >= 0; k--) {
    const i = intentos[k];
    const estado = estadoVisible(i, ahora);
    if (estado === "abierto" || estado === "vencido") continue;
    return { codigo: i.codigo, estado, monto: i.monto, tarjeta: i.tarjeta, fecha: i.confirmadoEn || i.creado, autorizacion: i.autorizacion, pasarela: i.pasarela ?? "PayPhone" };
  }
  return null;
}

/** Minutos desde que se abrió la cajita. */
export function minutosDesde(iso: string, ahora: Date = new Date()): number {
  const t = Date.parse(iso);
  return Number.isFinite(t) ? (ahora.getTime() - t) / 60000 : Infinity;
}

/**
 * Cómo se muestra un intento. "sin_respuesta" = volvió de PayPhone pero aún no
 * pudimos confirmarlo: el botón se esconde ("No pagues otra vez").
 * DeUna guarda su ID desde que se pide el cobro: abierto = esperando el pago
 * hasta que vence el QR (15 min).
 */
export function estadoVisible(i: { estado: EstadoPago; idTransaccion: string; creado: string; pasarela?: Pasarela }, ahora: Date = new Date()): PagoVisible["estado"] {
  if (i.pasarela === "DeUna" && i.estado === "Abierto") {
    return minutosDesde(i.creado, ahora) > MINUTOS_VIGENCIA_DEUNA ? "vencido" : "abierto";
  }
  switch (i.estado) {
    case "Aplicado": return "recibido";
    case "Aprobado": return "sin_respuesta";
    case "En revisión": return "revision";
    case "Rechazado": return "rechazado";
    case "Vencido": return "vencido";
    case "Por asignar":
    case "No corresponde": return "revision";
    case "Abierto":
      if (i.idTransaccion) return "sin_respuesta";
      return minutosDesde(i.creado, ahora) > MINUTOS_VIGENCIA_CAJITA ? "vencido" : "abierto";
  }
}

/** Qué medios se ofrecen en la caja (cada uno se enciende por separado). */
export type MediosPago = { tarjeta: boolean; deuna: boolean };

/** Lo que la página del cliente recibe para pintar la caja. */
export type PagoEnLineaVista = { disponible: boolean; opciones: OpcionDePago[]; ultimo: PagoVisible | null; medios: MediosPago };

export const SIN_MEDIOS: MediosPago = { tarjeta: false, deuna: false };

/** Texto del campo principal de la tabla: "PL-000001 · OP-142 · $205.00 · PayPhone". */
export function resumenPago(input: { codigo: string; cuenta: string; monto: number; pasarela: Pasarela; ambiente: Ambiente }): string {
  return [input.codigo, input.cuenta, usd(input.monto), input.pasarela, input.ambiente === "Prueba" ? "PRUEBA" : ""].filter(Boolean).join(" · ");
}
