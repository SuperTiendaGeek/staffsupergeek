// Presentación del estado vigente; nunca cambia las respuestas ni el historial.
import { normalizarPrioridad, type LineaPresupuesto, type TonoEstado } from "./reglas";

export function seleccionableParaCarga(l: Pick<LineaPresupuesto, "estado" | "garantia" | "solicitudId" | "operacionId">): boolean {
  if (l.garantia === "Propuesta") return false;
  if (l.estado === "Propuesta") return true;
  // Ya se gestionó su carga: la compra (o la operación anterior) continúa por
  // su propio flujo. Reintentar no debe volver a ofrecer esa misma gestión.
  return l.estado === "Aprobada" && !l.solicitudId && !l.operacionId;
}

export type AvisoDecision = { texto: string; fecha: string; tono: TonoEstado };

export function avisoDecisionLinea(l: Pick<LineaPresupuesto,
  "estado" | "garantia" | "aprobadoPor" | "fechaAprobacion" | "respuestaCliente" | "fechaRespuestaCliente" | "prioridad" | "grupoAlternativas"
>): AvisoDecision | null {
  if (l.estado === "Aprobada" || l.estado === "Cargada") {
    if (l.garantia === "Confirmada") return null; // No fue una aprobación del cliente.
    const autor = l.aprobadoPor.trim();
    const porEnlace = l.respuestaCliente === "Aprobó" && /^Cliente:.*\(enlace\)$/i.test(autor);
    return {
      texto: porEnlace ? "✓ El cliente aprobó por el enlace" : autor ? `✓ Aprobado por ${autor}` : "✓ Aprobado",
      fecha: l.fechaAprobacion || (porEnlace ? l.fechaRespuestaCliente ?? "" : ""),
      tono: "exito",
    };
  }
  if (!l.respuestaCliente) return null;
  if (l.estado === "Propuesta") {
    return {
      texto: `Respuesta anterior: el cliente ${l.respuestaCliente === "Aprobó" ? "aprobó" : "no aprobó"} por el enlace — pendiente de nueva aprobación`,
      fecha: l.fechaRespuestaCliente ?? "",
      tono: "neutro",
    };
  }
  if (l.respuestaCliente === "Aprobó") {
    return { texto: "Línea rechazada · ver historial", fecha: "", tono: "neutro" };
  }
  const necesaria = normalizarPrioridad(l.prioridad) === "Necesaria" && !l.grupoAlternativas;
  return {
    texto: necesaria ? "⚠ El cliente NO aprobó algo NECESARIO por el enlace — sin esto no se puede reparar" : "✕ El cliente no aprobó por el enlace",
    fecha: l.fechaRespuestaCliente ?? "",
    tono: necesaria ? "peligro" : "neutro",
  };
}
