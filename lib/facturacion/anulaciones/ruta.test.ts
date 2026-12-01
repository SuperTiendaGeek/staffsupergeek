// Ejecuta el endpoint real con sesión simulada y fetch cerrado a datos locales.
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import path from "node:path";

async function main() {
  const requireTest = createRequire(path.join(process.cwd(), "lib/facturacion/anulaciones/ruta.test.ts"));
  const authPath = requireTest.resolve("../api-auth.ts");
  const authAnterior = requireTest.cache[authPath];
  const fetchOriginal = global.fetch;
  const envAnterior = { token: process.env.AIRTABLE_API_KEY, base: process.env.AIRTABLE_BASE_ID };
  process.env.AIRTABLE_API_KEY = "test";
  process.env.AIRTABLE_BASE_ID = "appTEST";
  // Solo se sustituye la autenticación de Next (cookies requiere un servidor).
  // La ruta, el guard, las lecturas y las escrituras son los de la aplicación.
  requireTest.cache[authPath] = {
    id: authPath, filename: authPath, loaded: true,
    exports: { requireFacturacionSession: async () => ({ response: null, session: { user: { nombre: "Prueba" } } }) },
  } as NodeModule;
  let fallaNC = false;
  let estadoNC = "AUTORIZADO";
  const escrituras: Record<string, unknown>[] = [];
  const factura: Record<string, unknown> = {
    "Número de Factura": "001-002-000000884", Estado: "AUTORIZADO", Ambiente: "PRODUCCIÓN",
    "Fecha de Emisión": new Date().toISOString().slice(0, 10), "Cliente - Identificación": "0912345678",
    "Notas de Crédito Electrónicas": ["recNC10"], "Estado Anulación": "Solicitada",
    "Fecha Solicitud Anulación": "2026-12-01",
  };
  global.fetch = (async (input, init) => {
    const url = new URL(String(input));
    assert.equal(url.hostname, "api.airtable.com");
    const pathname = decodeURIComponent(url.pathname);
    if (init?.method && init.method !== "GET") {
      assert.ok(pathname.endsWith("/Facturas Electrónicas/rec884"), "Nunca se escribe en inventario, cuentas ni movimientos");
      const fields = JSON.parse(String(init.body)).fields;
      escrituras.push(fields);
      Object.assign(factura, fields);
      return new Response(JSON.stringify({ id: "rec884", fields: factura }));
    }
    if (pathname.endsWith("/Facturas Electrónicas/rec884")) return new Response(JSON.stringify({ id: "rec884", fields: factura }));
    if (pathname.endsWith("/Notas de Crédito Electrónicas/recNC10")) {
      return fallaNC ? new Response("{}", { status: 503 }) : new Response(JSON.stringify({ fields: { Estado: estadoNC, "Número de Nota de Crédito": "001-002-000000010" } }));
    }
    throw new Error("Lectura externa inesperada");
  }) as typeof fetch;
  try {
    const { POST, GET } = requireTest("../../../app/api/facturacion/anulaciones/[recordId]/route.ts") as typeof import("../../../app/api/facturacion/anulaciones/[recordId]/route");
    const params = { params: Promise.resolve({ recordId: "rec884" }) };
    const post = (accion: string) => POST(new Request("http://localhost/api/facturacion/anulaciones/rec884", { method: "POST", body: JSON.stringify({ accion }) }), params);
    const respuestaDetalle = await GET(new Request("http://localhost"), params);
    assert.equal((await respuestaDetalle.json()).data.permitida, false);
    for (const accion of ["solicitar", "confirmar"]) {
      const r = await post(accion);
      assert.equal(r.status, 409, `${accion} bloqueada con NC autorizada`);
      assert.ok((await r.json()).error.includes("nota de crédito 001-002-000000010"));
    }
    assert.equal(escrituras.length, 0, "Caso 884: ninguna escritura ni doble reverso");
    for (const estado of ["RECIBIDA", "PENDIENTE"]) {
      estadoNC = estado;
      for (const accion of ["solicitar", "confirmar"]) {
        const r = await post(accion);
        assert.equal(r.status, 409, `${accion} bloqueada con NC ${estado}`);
        assert.ok((await r.json()).error.includes("en proceso en el SRI"));
      }
    }
    assert.equal(escrituras.length, 0, "NC en proceso: ninguna escritura ni reverso");
    fallaNC = true;
    for (const accion of ["solicitar", "confirmar"]) assert.equal((await post(accion)).status, 503, `${accion} bloqueada si no se puede leer la NC`);
    assert.equal(escrituras.length, 0);
    assert.equal((await post("retirar")).status, 200, "Retirar está disponible aunque falle la lectura de NC");
    assert.deepEqual(escrituras, [{ "Estado Anulación": null, "Fecha Solicitud Anulación": null }]);
    assert.equal(factura.Estado, "AUTORIZADO");
    assert.equal((await post("retirar")).status, 409, "Solo se retiran solicitudes pendientes");
    // Rechazar sigue representando la decisión del SRI; no se confunde con retirar.
    factura["Estado Anulación"] = "Solicitada";
    assert.equal((await post("rechazar")).status, 200);
    assert.equal(escrituras[1]["Estado Anulación"], "Rechazada");
    fallaNC = false;
    estadoNC = "ANULADA";
    assert.equal((await post("solicitar")).status, 200, "Una NC anulada permite solicitar (si se cumplen los demás requisitos)");
  } finally {
    global.fetch = fetchOriginal;
    if (authAnterior) requireTest.cache[authPath] = authAnterior; else delete requireTest.cache[authPath];
    if (envAnterior.token === undefined) delete process.env.AIRTABLE_API_KEY; else process.env.AIRTABLE_API_KEY = envAnterior.token;
    if (envAnterior.base === undefined) delete process.env.AIRTABLE_BASE_ID; else process.env.AIRTABLE_BASE_ID = envAnterior.base;
  }
  console.log("Endpoint de anulaciones · solicitar/confirmar sin doble reverso y retirar: OK");
}
main().catch((error) => { console.error(error); process.exitCode = 1; });
