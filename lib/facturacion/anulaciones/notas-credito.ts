// Una NC autorizada ya revirtió la venta; una en proceso todavía puede revertirla.
// Regla pura, compartida por el servidor y las comprobaciones de la UI.
export type NotaCreditoAnulacion = {
  numeroNotaCredito: string;
  estado: string;
};

export type RevisionAnulacion = {
  permitida: boolean;
  motivo: string;
  causa?: "nota_credito" | "lectura";
};

export const ERROR_LECTURA_NOTAS_CREDITO = "No se pudieron revisar las notas de crédito de esta factura. No se permite solicitar ni confirmar la anulación hasta poder verificarlas. Vuelve a intentar.";

/** null (en la lista o en un registro) significa lectura fallida, nunca ausencia de NC. */
export function revisarNotasCreditoParaAnulacion(notas: readonly (NotaCreditoAnulacion | null)[] | null): RevisionAnulacion {
  const autorizada = notas?.find((n) => n?.estado.trim().toUpperCase() === "AUTORIZADO");
  if (autorizada) {
    const numero = autorizada.numeroNotaCredito.trim() || "sin número registrado";
    return {
      permitida: false,
      causa: "nota_credito",
      motivo: `Esta factura ya tiene la nota de crédito ${numero}: la venta ya está revertida. No se anula. Si el cliente quiere su dinero, devuélvelo desde su saldo a favor (ficha del cliente → Devolver).`,
    };
  }
  const enProceso = notas?.find((n) => ["RECIBIDA", "PENDIENTE"].includes(n?.estado.trim().toUpperCase() ?? ""));
  if (enProceso) {
    const numero = enProceso.numeroNotaCredito.trim() || "sin número registrado";
    return {
      permitida: false,
      causa: "nota_credito",
      motivo: `Esta factura tiene la nota de crédito ${numero} en proceso en el SRI. Espera a que se resuelva: si se autoriza, la venta ya queda revertida y no se anula.`,
    };
  }
  const resueltasSinAutorizacion = new Set(["ANULADA", "DEVUELTA", "NO AUTORIZADO"]);
  if (!notas || notas.some((n) => !n || !resueltasSinAutorizacion.has(n.estado.trim().toUpperCase()))) {
    return { permitida: false, causa: "lectura", motivo: ERROR_LECTURA_NOTAS_CREDITO };
  }
  return { permitida: true, motivo: "" };
}
