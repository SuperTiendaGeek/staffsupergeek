// Regresión: separar una unidad recibida conserva el packing histórico y
// sus costos. Todo ocurre en memoria, sin llamadas a la base real.
import assert from "node:assert/strict";
import { systemShippingV2Access } from "../access";
import { moverActivoShippingV2 } from "../airtable";
import { SHIPPING_V2_ITEM_FIELDS as I, SHIPPING_V2_PACKING_FIELDS as P, SHIPPING_V2_TABLES as T } from "../schema.generated";
import {
  activarEnvFalso, limpiarEnvFalso, construirFetchDouble, crearEstadoDouble,
  crearRegistroDouble, registrarTablaDouble,
} from "../../finanzas/__tests__/_airtableDouble";

const fetchOriginal = global.fetch;
const admin = { actor: "Administrador Test", access: { ...systemShippingV2Access(), isSiteAdmin: true } };
const movimiento = { accion: "uso-local" as const, cantidad: 1, motivo: "Se usa en local" };

async function main() {
  activarEnvFalso();
  const state = crearEstadoDouble();
  for (const tabla of [...Object.values(T), "Shipping Kardex"]) registrarTablaDouble(state, tabla);
  const itemId = crearRegistroDouble(state, T.items, {
    [I.sku]: "ADP-000001", [I.nombre]: "Adaptadores Wi-Fi y Bluetooth 2 en 1",
    [I.tipoOperacion]: "Compra a proveedor", [I.tipoItem]: "Repuesto", [I.categoria]: "Adaptador",
    [I.estadoItem]: "Disponible", [I.recibido]: true, [I.cantidad]: 5,
    [I.cantidadReservada]: 0, [I.requierePago]: true, [I.unidadesCompradas]: 5,
    [I.costoProveedor]: 8, [I.costoLogisticoAsignado]: 0.56,
    [I.unidadesEnPacking]: 5, [I.fleteAsignadoRegistro]: 2.8,
  });
  const packingId = crearRegistroDouble(state, T.packings, {
    [P.packingId]: "PK-HISTORICO", [P.estado]: "Recibido", [P.itemsIncluidos]: [itemId],
  });
  const items = state.otras.get(T.items)!;
  items.get(itemId)!.fields["Shipping Packings"] = [packingId];
  const packingAntes = JSON.stringify(state.otras.get(T.packings)!.get(packingId));
  const doble = construirFetchDouble(state);
  let escrituras = 0;
  let noLeerPacking = false;
  global.fetch = (async (input, init) => {
    const url = new URL(String(input));
    assert.equal(url.hostname, "api.airtable.com", "Solo se permite Airtable simulado");
    assert.equal(url.pathname.split("/")[2], "appFAKEBASE0001", "Solo se permite la base ficticia");
    if (init?.method && init.method !== "GET") escrituras++;
    if (noLeerPacking && url.pathname.endsWith(`/${packingId}`)) return new Response("No disponible", { status: 404 });
    // La comprobación de SKU usa LOWER, fuera del subconjunto de fórmulas
    // del doble compartido. Se evalúa aquí sin ampliar los demás tests.
    const sku = url.searchParams.get("filterByFormula")?.match(/^LOWER\(\{SKU\}\) = LOWER\('([^']+)'\)$/)?.[1];
    if (sku) {
      const records = [...items.values()].filter((r) => String(r.fields[I.sku]).toLowerCase() === sku.toLowerCase());
      return new Response(JSON.stringify({ records }), { status: 200 });
    }
    return doble(url, init);
  }) as typeof fetch;

  state.otras.get(T.packings)!.get(packingId)!.fields[P.estado] = "En tránsito";
  await assert.rejects(moverActivoShippingV2(itemId, movimiento, admin), /Está dentro de una caja/);
  assert.equal(escrituras, 0, "Packing en tránsito: ninguna escritura");
  state.otras.get(T.packings)!.get(packingId)!.fields[P.estado] = "Recibido";
  noLeerPacking = true;
  await assert.rejects(moverActivoShippingV2(itemId, movimiento, admin));
  assert.equal(escrituras, 0, "Packing ilegible: ninguna escritura");
  noLeerPacking = false;

  const resultado = await moverActivoShippingV2(itemId, movimiento, admin);
  assert.ok(resultado.nuevoId, "Se crea la unidad de uso local");
  const original = items.get(itemId)!.fields;
  const nuevo = items.get(resultado.nuevoId)!.fields;
  assert.equal(original[I.cantidad], 4);
  assert.equal(original[I.unidadesCompradas], 4, "El respaldo pendiente no se duplica");
  assert.notEqual(original[I.esUsoLocal], true);
  assert.deepEqual(original["Shipping Packings"], [packingId], "Se conserva el historial logístico");
  assert.equal(original[I.unidadesEnPacking], 5, "Se conserva la cantidad que viajó");
  assert.equal(original[I.fleteAsignadoRegistro], 2.8, "No se recalcula el flete histórico");
  assert.equal(nuevo[I.cantidad], 1);
  assert.equal(nuevo[I.esUsoLocal], true);
  assert.equal(nuevo[I.recibido], true);
  assert.equal(nuevo[I.requierePago], true, "La unidad conserva su obligación de respaldo");
  assert.equal(nuevo[I.costoProveedor], 8);
  assert.equal(nuevo["Otros costos asignados registro"], 0.56, "La unidad conserva su parte del costo logístico");
  assert.equal(nuevo["Shipping Packings"], undefined, "La unidad nueva no reabre la caja");
  assert.equal(JSON.stringify(state.otras.get(T.packings)!.get(packingId)), packingAntes, "La caja no se modifica");
  const kardex = [...state.otras.get("Shipping Kardex")!.values()];
  assert.equal(kardex.length, 2, "El traslado deja salida y entrada en Kardex");
  console.log("✓ Separación 1 de 5: cantidades, respaldo, costos, packing histórico y Kardex conservados");
  console.log("✓ Packing en tránsito o ilegible: sin escrituras");
}

main().catch((error) => { console.error(error); process.exitCode = 1; }).finally(() => {
  global.fetch = fetchOriginal;
  limpiarEnvFalso();
});
