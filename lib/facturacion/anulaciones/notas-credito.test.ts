import assert from "node:assert/strict";
import { ERROR_LECTURA_NOTAS_CREDITO, revisarNotasCreditoParaAnulacion } from "./notas-credito";

// Regresión: factura 001-002-000000884, revertida por la NC total 001-002-000000010.
const nc884 = { numeroNotaCredito: "001-002-000000010", estado: "AUTORIZADO" };
const mensaje884 = "Esta factura ya tiene la nota de crédito 001-002-000000010: la venta ya está revertida. No se anula. Si el cliente quiere su dinero, devuélvelo desde su saldo a favor (ficha del cliente → Devolver).";
const revision884 = revisarNotasCreditoParaAnulacion([nc884]);
assert.equal(revision884.permitida, false, "La factura 884 con su NC autorizada no puede solicitarse ni confirmarse");
assert.equal(revision884.motivo, mensaje884);
assert.equal(revision884.causa, "nota_credito");

assert.equal(revisarNotasCreditoParaAnulacion([]).permitida, true, "Sin NC se puede continuar con las demás validaciones");
for (const estado of ["ANULADA", "DEVUELTA", "NO AUTORIZADO"]) {
  assert.equal(revisarNotasCreditoParaAnulacion([{ ...nc884, estado }]).permitida, true, `${estado} no revirtió la venta`);
  assert.equal(revisarNotasCreditoParaAnulacion([{ ...nc884, estado }, nc884]).motivo, mensaje884, "Basta una NC autorizada entre varias");
}
for (const estado of ["RECIBIDA", "PENDIENTE"]) {
  const nota = { ...nc884, estado };
  const revision = revisarNotasCreditoParaAnulacion([nota]);
  assert.equal(revision.permitida, false, `${estado} bloquea hasta que el SRI resuelva la NC`);
  assert.equal(revision.causa, "nota_credito");
  assert.equal(revision.motivo, "Esta factura tiene la nota de crédito 001-002-000000010 en proceso en el SRI. Espera a que se resuelva: si se autoriza, la venta ya queda revertida y no se anula.");
  assert.equal(revisarNotasCreditoParaAnulacion([{ ...nc884, estado: "DEVUELTA" }, nota]).permitida, false, "Una NC devuelta no oculta otra en proceso");
  assert.equal(revisarNotasCreditoParaAnulacion([nota, nc884]).motivo, mensaje884, "La NC autorizada conserva prioridad sobre una en proceso");
}
assert.equal(revisarNotasCreditoParaAnulacion([{ ...nc884, estado: " autorizado " }]).permitida, false);
// Sin comparar importes ni saldo disponible: cualquier NC autorizada bloquea,
// incluso parcial, consumida o con el dinero ya devuelto.
assert.equal(revisarNotasCreditoParaAnulacion([{ numeroNotaCredito: "NC parcial", estado: "AUTORIZADO" }]).permitida, false);
for (const notas of [null, [null], [{ ...nc884, estado: "" }], [{ ...nc884, estado: "DESCONOCIDO" }]]) {
  const revision = revisarNotasCreditoParaAnulacion(notas);
  assert.equal(revision.permitida, false, "Lectura ausente/incompleta nunca equivale a no tener NC");
  assert.equal(revision.motivo, ERROR_LECTURA_NOTAS_CREDITO);
}
assert.equal(revisarNotasCreditoParaAnulacion([null, nc884]).motivo, mensaje884, "Una NC autorizada conocida conserva el aviso aunque otra no se pueda leer");
console.log("Anulación · caso 884 y regla de NC: OK");
