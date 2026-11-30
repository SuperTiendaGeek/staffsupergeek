import assert from "node:assert/strict";
import { avisoDecisionLinea, seleccionableParaCarga } from "../presupuesto/presentacion";

const teclado = {
  estado: "Aprobada" as const,
  garantia: "" as const,
  solicitudId: "recSOL35",
  operacionId: null,
  aprobadoPor: "Maritza Moreno",
  fechaAprobacion: "2026-11-28T16:29:16.419Z",
  respuestaCliente: "No aprobó" as const,
  fechaRespuestaCliente: "2026-11-26T22:29:16.652Z",
  prioridad: "Necesaria" as const,
  grupoAlternativas: "",
  historial: "El cliente NO aprobó desde el enlace.\nMaritza Moreno: Aprobada por el cliente.",
};
const antes = JSON.stringify(teclado);
const aviso = avisoDecisionLinea(teclado)!;
assert.equal(aviso.texto, "✓ Aprobado por Maritza Moreno");
assert.equal(aviso.fecha, teclado.fechaAprobacion);
assert.equal(aviso.tono, "exito");
assert.equal(seleccionableParaCarga(teclado), false, "SOL-000035 existente: no se ofrece reintentar");
assert.equal(JSON.stringify(teclado), antes, "Se conservan la respuesta del enlace y el historial original");

assert.equal(avisoDecisionLinea({ ...teclado, estado: "Cargada" })?.tono, "exito",
  "Después de comprar el teclado, tampoco reaparece el rechazo anterior");
const porEnlace = avisoDecisionLinea({ ...teclado, respuestaCliente: "Aprobó", aprobadoPor: "Cliente: Ana (enlace)" })!;
assert.equal(porEnlace.texto, "✓ El cliente aprobó por el enlace");
assert.equal(avisoDecisionLinea({ ...teclado, aprobadoPor: "", fechaAprobacion: "" })?.texto, "✓ Aprobado",
  "Los datos anteriores sin autor no inventan un canal de aprobación");
assert.equal(avisoDecisionLinea({ ...teclado, garantia: "Confirmada" }), null,
  "Una garantía confirmada por la tienda no se anuncia como aprobación del cliente");

const rechazoVigente = avisoDecisionLinea({ ...teclado, estado: "Rechazada" })!;
assert.equal(rechazoVigente.tono, "peligro", "Un rechazo necesario vigente conserva el aviso");
assert.ok(rechazoVigente.texto.includes("NO aprobó"));
assert.equal(avisoDecisionLinea({ ...teclado, estado: "Rechazada", respuestaCliente: "Aprobó" })?.tono, "neutro",
  "Una línea que se rechazó después no muestra una aprobación anterior como vigente");
const repropuesta = avisoDecisionLinea({ ...teclado, estado: "Propuesta" })!;
assert.equal(repropuesta.tono, "neutro");
assert.ok(repropuesta.texto.startsWith("Respuesta anterior:"));
assert.ok(repropuesta.texto.includes("pendiente de nueva aprobación"));
assert.equal(avisoDecisionLinea({ ...teclado, estado: "Propuesta", respuestaCliente: "" }), null);

assert.equal(seleccionableParaCarga({ ...teclado, estado: "Propuesta" }), true, "Se permite aprobar una propuesta");
assert.equal(seleccionableParaCarga({ ...teclado, solicitudId: null }), true, "Sin solicitud, sí se puede recuperar una carga fallida");
assert.equal(seleccionableParaCarga({ ...teclado, solicitudId: null, operacionId: "recOP" }), false,
  "El flujo anterior con operación tampoco ofrece reintentos sin efecto");
assert.equal(seleccionableParaCarga({ ...teclado, estado: "Propuesta", garantia: "Propuesta" }), false);
assert.equal(seleccionableParaCarga({ ...teclado, estado: "Cargada", solicitudId: null }), false);
assert.equal(seleccionableParaCarga({ ...teclado, estado: "Rechazada", solicitudId: null }), false);
console.log("Presupuesto: aprobación vigente, historial intacto y reintentos pertinentes OK");
