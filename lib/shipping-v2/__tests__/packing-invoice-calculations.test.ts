// Regresión de PK-20260930-98276 / OC-000037: regalos y centavos.
// Solo usa Airtable en memoria; cualquier escritura hace fallar la prueba.
import assert from "node:assert/strict";
import { getShippingV2PackingInvoiceData } from "../airtable";
import { systemShippingV2Access } from "../access";
import { resumenOrden } from "../ordenes-compra";
import { round2 } from "../../finanzas/validaciones";
import {
  SHIPPING_V2_ITEM_FIELDS as I,
  SHIPPING_V2_PACKING_FIELDS as P,
  SHIPPING_V2_PROVIDER_FIELDS as V,
  SHIPPING_V2_TABLES as T,
} from "../schema.generated";
import {
  activarEnvFalso,
  limpiarEnvFalso,
  construirFetchDouble,
  crearEstadoDouble,
  crearRegistroDouble,
} from "../../finanzas/__tests__/_airtableDouble";

type Linea = {
  cantidad: number;
  costoProveedor: number | null;
  esRegalo?: boolean;
  precioVenta?: number;
  precioVentaSugerido?: number;
};

// Las mismas cantidades y costos que los 38 renglones del caso reportado.
const compras: Array<[number, number]> = [
  [1, 70], [1, 45], [1, 45], [9, 6.6666], [24, 4.1666],
  [1, 2.222], [1, 2.222], [1, 2.222], [1, 2.222], [5, 2.222],
  [1, 4], [1, 3.33], [1, 3.33], [1, 3.33], [1, 10], [1, 15],
  [1, 25], [2, 8], [1, 15], [1, 30], [1, 22], [1, 25], [1, 15],
  [1, 50], [1, 95], [1, 35], [1, 5], [1, 8], [1, 15], [2, 5], [1, 5],
];
const casoReal: Linea[] = [
  ...compras.map(([cantidad, costoProveedor]) => ({ cantidad, costoProveedor })),
  { cantidad: 1, costoProveedor: null, esRegalo: true },
  { cantidad: 8, costoProveedor: 4.25 },
  { cantidad: 1, costoProveedor: 8 },
  { cantidad: 1, costoProveedor: null, esRegalo: true, precioVenta: 17 },
  { cantidad: 2, costoProveedor: null, esRegalo: true, precioVenta: 12 },
  { cantidad: 1, costoProveedor: null, esRegalo: true, precioVenta: 25 },
  { cantidad: 1, costoProveedor: null, esRegalo: true, precioVenta: 15 },
];

async function factura(lineas: Linea[]) {
  activarEnvFalso();
  const fetchOriginal = global.fetch;
  try {
    const state = crearEstadoDouble();
    const proveedor = crearRegistroDouble(state, T.proveedores, {
      [V.proveedorId]: "PROVEEDOR-FACTURA",
      [V.nombre]: "Proveedor de prueba",
      [V.estado]: "Activo",
    });
    const ids = lineas.map((linea, n) => crearRegistroDouble(state, T.items, {
      [I.sku]: `TEST-${n + 1}`,
      [I.nombre]: `Artículo ${n + 1}`,
      [I.skuProveedor]: `PROV-${n + 1}`,
      [I.proveedorCompra]: [proveedor],
      [I.cantidad]: linea.cantidad,
      [I.unidadesCompradas]: linea.cantidad,
      [I.costoProveedor]: linea.costoProveedor,
      [I.esRegalo]: linea.esRegalo === true,
      [I.requierePago]: linea.esRegalo !== true,
      [I.precioVentaFinal]: linea.precioVenta,
      [I.precioVentaSugerido]: linea.precioVentaSugerido,
      [I.estadoItem]: "En tránsito",
    }));
    const packing = crearRegistroDouble(state, T.packings, {
      [P.packingId]: "PK-TEST-FACTURA",
      [P.estado]: "En tránsito",
      [P.proveedorResponsable]: [proveedor],
      [P.itemsIncluidos]: ids,
    });
    crearRegistroDouble(state, "Shipping Destinatarios", {
      Destinatario: "Destinatario de prueba",
      "Packing vinculado": [packing],
    });
    const antes = JSON.stringify([...state.otras].map(([tabla, registros]) => [tabla, [...registros]]));
    const doubleFetch = construirFetchDouble(state);
    global.fetch = (async (input, init) => {
      assert.equal((init?.method ?? "GET").toUpperCase(), "GET", "Calcular la factura no escribe registros");
      return doubleFetch(String(input), init);
    }) as typeof fetch;

    const data = await getShippingV2PackingInvoiceData(packing, systemShippingV2Access());
    assert.equal(JSON.stringify([...state.otras].map(([tabla, registros]) => [tabla, [...registros]])), antes,
      "La factura conserva artículos, packings y demás registros");
    return data;
  } finally {
    global.fetch = fetchOriginal;
    limpiarEnvFalso();
  }
}

async function main() {
  const data = await factura(casoReal);
  const orden = resumenOrden({ articulos: casoReal.map((linea, n) => ({
    ...linea, id: `item-${n}`, unidadesCompradas: linea.cantidad, requierePago: !linea.esRegalo,
  })) });
  assert.equal(orden.total, 791.98);
  assert.equal(data.items.length, 38, "Los regalos conservan su renglón y su cantidad");
  assert.equal(data.totals.total, 791.98, "La factura cuadra con la OC, sin los $81 de precios de venta ni el centavo extra");
  assert.equal(data.totals.subtotal, orden.total);
  assert.equal(data.totals.total, round2(data.items.reduce((s, linea) => s + linea.lineTotal, 0)),
    "El total coincide con la suma de los importes impresos");
  for (let n = 0; n < casoReal.length; n++) {
    const linea = data.items[n];
    assert.equal(linea.quantity, casoReal[n].cantidad);
    assert.equal(linea.lineTotal, round2(linea.lineTotal), "Cada renglón se redondea a centavos");
    if (casoReal[n].esRegalo) {
      assert.equal(linea.unitPrice, 0, "Un regalo no toma el precio de venta");
      assert.equal(linea.lineTotal, 0);
      assert.ok(!data.warnings.some((w) => w.includes(`TEST-${n + 1} sin precio/costo`)),
        "Un regalo sin costo es válido");
    }
  }

  const regaloConCosto = await factura([{ cantidad: 2, costoProveedor: 20, esRegalo: true, precioVenta: 50 }]);
  assert.equal(regaloConCosto.items[0].unitPrice, 0, "La marca de regalo prevalece incluso con un costo heredado");
  assert.equal(regaloConCosto.totals.total, 0);

  const sinCosto = await factura([{ cantidad: 2, costoProveedor: null, precioVentaSugerido: 100, precioVenta: 120 }]);
  assert.equal(sinCosto.items[0].unitPrice, 0, "Una compra sin costo no se valoriza con el precio de venta");
  assert.equal(sinCosto.totals.total, 0);
  assert.ok(sinCosto.warnings.some((w) => w.includes("TEST-1 sin precio/costo proveedor")),
    "La compra sin costo conserva el aviso para revisión");

  const compra = await factura([{ cantidad: 3, costoProveedor: 10, precioVenta: 80 }]);
  assert.equal(compra.items[0].unitPrice, 10);
  assert.equal(compra.totals.total, 30, "Una compra normal conserva su costo de proveedor");
  console.log("Factura de packing: regalos, costos, redondeo y lectura sin escrituras OK");
}

main().catch((error) => { console.error(error); process.exitCode = 1; });
