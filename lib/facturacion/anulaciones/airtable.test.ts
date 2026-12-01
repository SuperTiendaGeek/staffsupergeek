import assert from "node:assert/strict";
import { listarSolicitudesAnulacion, retirarSolicitudAnulacion, revisarAnulacionFactura } from "./airtable";

async function main() {
  const fetchOriginal = global.fetch;
  const envAnterior = { token: process.env.AIRTABLE_API_KEY, base: process.env.AIRTABLE_BASE_ID };
  process.env.AIRTABLE_API_KEY = "test";
  process.env.AIRTABLE_BASE_ID = "appTEST";
  let factura: Record<string, unknown> = {};
  let notas: Record<string, Record<string, unknown> | null> = {};
  let fallaFactura = false;
  let fallaEscritura = false;
  const escrituras: Record<string, unknown>[] = [];
  const responder = (data: unknown, status = 200) => new Response(JSON.stringify(data), { status });
  global.fetch = (async (input, init) => {
    const url = new URL(String(input));
    const pathname = decodeURIComponent(url.pathname);
    assert.equal(url.hostname, "api.airtable.com", "No hay llamadas a SRI ni otros servicios");
    if (init?.method && init.method !== "GET") {
      assert.equal(init.method, "PATCH");
      assert.ok(pathname.endsWith("/Facturas Electrónicas/rec884"), "No hay escrituras contables ni de inventario");
      const body = JSON.parse(String(init.body));
      escrituras.push(body.fields);
      if (fallaEscritura) return responder({}, 503);
      factura = { ...factura, ...body.fields };
      return responder({ id: "rec884", fields: factura });
    }
    if (pathname.endsWith("/Facturas Electrónicas/rec884")) {
      return fallaFactura ? responder({}, 503) : responder({ id: "rec884", fields: factura });
    }
    if (pathname.endsWith("/Facturas Electrónicas")) {
      assert.ok(url.searchParams.getAll("fields[]").includes("Notas de Crédito Electrónicas"));
      return responder({ records: [{ id: "rec884", fields: factura }] });
    }
    if (pathname.includes("/Notas de Crédito Electrónicas/")) {
      const fields = notas[pathname.split("/").pop()!];
      return fields ? responder({ fields }) : responder({}, 503);
    }
    throw new Error("Lectura no prevista en el doble");
  }) as typeof fetch;
  try {
    factura = {
      "Número de Factura": "001-002-000000884", Estado: "AUTORIZADO", Total: 490,
      "Estado Anulación": "Solicitada", "Fecha Solicitud Anulación": "2026-12-01",
      "Notas de Crédito Electrónicas": ["recNC10"],
    };
    notas = { recNC10: { "Número de Nota de Crédito": "001-002-000000010", Estado: "AUTORIZADO", Total: 490, "Saldo Disponible": 0 } };
    assert.equal((await revisarAnulacionFactura("rec884")).causa, "nota_credito", "Factura 884 con NC total ya consumida/reembolsada: bloqueada");
    const [pendiente] = await listarSolicitudesAnulacion();
    assert.equal(pendiente.revisionAnulacion.permitida, false, "Solicitud antigua con NC autorizada se lista bloqueada");
    assert.ok(pendiente.revisionAnulacion.motivo.includes("001-002-000000010"));
    assert.equal(escrituras.length, 0, "Revisar/listar no modifica ningún registro");

    for (const estado of ["ANULADA", "DEVUELTA", "NO AUTORIZADO"]) {
      notas.recNC10!.Estado = estado;
      assert.equal((await revisarAnulacionFactura("rec884")).permitida, true);
    }
    // Una NC puede autorizarse después de abrir el detalle o solicitar la anulación.
    notas.recNC10!.Estado = "AUTORIZADO";
    assert.equal((await revisarAnulacionFactura("rec884")).permitida, false, "La comprobación relee el estado, sin caché permisivo");

    notas.recNC10 = null;
    assert.equal((await revisarAnulacionFactura("rec884")).causa, "lectura", "Fallo leyendo NC: cerrado");
    assert.equal((await listarSolicitudesAnulacion())[0].revisionAnulacion.permitida, false, "Fallo de NC no habilita Confirmar en pendientes");
    fallaFactura = true;
    assert.equal((await revisarAnulacionFactura("rec884")).permitida, false, "Fallo leyendo factura: cerrado");
    fallaFactura = false;
    factura["Notas de Crédito Electrónicas"] = "recNC10";
    assert.equal((await revisarAnulacionFactura("rec884")).permitida, false, "Vínculo malformado: cerrado");
    delete factura["Notas de Crédito Electrónicas"];
    assert.equal((await revisarAnulacionFactura("rec884")).permitida, true, "Campo omitido por Airtable significa vínculo vacío");

    // Retirar funciona incluso si la NC no se puede leer: no necesita revertir nada.
    factura["Notas de Crédito Electrónicas"] = ["recNC10"];
    assert.equal(await retirarSolicitudAnulacion("rec884"), true);
    assert.deepEqual(escrituras, [{ "Estado Anulación": null, "Fecha Solicitud Anulación": null }]);
    assert.equal(factura.Estado, "AUTORIZADO", "Retirar conserva el estado tributario de la factura");
    assert.equal(await retirarSolicitudAnulacion("rec884"), false, "Repetir el retiro no inventa una nueva solicitud");
    factura["Estado Anulación"] = "Solicitada";
    factura.Estado = "ANULADA";
    assert.equal(await retirarSolicitudAnulacion("rec884"), false, "No se retira una anulación ya confirmada");
    factura.Estado = "AUTORIZADO";
    fallaEscritura = true;
    await assert.rejects(retirarSolicitudAnulacion("rec884"), "Un fallo al guardar no se presenta como retiro exitoso");
  } finally {
    global.fetch = fetchOriginal;
    if (envAnterior.token === undefined) delete process.env.AIRTABLE_API_KEY; else process.env.AIRTABLE_API_KEY = envAnterior.token;
    if (envAnterior.base === undefined) delete process.env.AIRTABLE_BASE_ID; else process.env.AIRTABLE_BASE_ID = envAnterior.base;
  }
  console.log("Anulación · lecturas cerradas y retiro sin reversos: OK");
}
main().catch((error) => { console.error(error); process.exitCode = 1; });
