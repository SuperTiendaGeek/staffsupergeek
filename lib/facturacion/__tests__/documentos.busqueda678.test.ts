/**
 * Test — la pantalla de Facturación no encontraba la factura 001-002-000000678.
 * Ejecutar: npm test documentos.busqueda678
 *
 * El buscador traía los 100 documentos más recientes de cada tipo y filtraba
 * en memoria: una factura más vieja que esas 100 no aparecía aunque existiera.
 * Ahora la búsqueda es una fórmula de Airtable sobre todos los registros, y sin
 * búsqueda se navega un mes completo (todas sus páginas).
 * global.fetch es un doble en memoria; nunca toca Airtable.
 */

import { listarDocumentos } from "@/lib/facturacion/documentos/listar";
import {
  cuentaEnTotal, escaparFormula, etiquetaMes, formulaMes, formulaTexto,
  mesActualEcuador, mesValido, moverMes,
} from "@/lib/facturacion/documentos/busqueda";

let fallos = 0;
function assert(cond: boolean, msg: string): void {
  if (!cond) { fallos++; console.error("✗", msg); } else { console.log("✓", msg); }
}
const json = (data: unknown) => new Response(JSON.stringify(data), { status: 200, headers: { "Content-Type": "application/json" } });

const factura678 = {
  id: "rec678",
  fields: {
    "Número de Factura": "001-002-000000678", "Estado": "AUTORIZADO", "Ambiente": "PRODUCCIÓN",
    "Fecha de Emisión": "2026-08-14", "Cliente - Nombre": "DANILO QUISHPE", "Cliente - Identificación": "1003087861",
    "Total": 120,
  },
};

(async () => {
  // ── Reglas puras ────────────────────────────────────────────────────────
  assert(escaparFormula('a"b\\c') === 'a\\"b\\\\c', "escaparFormula: comillas y barras");
  assert(formulaTexto("  678 ", ["Número"]) === 'SEARCH("678",LOWER({Número}&""))', "formulaTexto: un campo, normalizado");
  assert(formulaTexto("Ana", ["A", "B"]).startsWith('OR(SEARCH("ana"'), "formulaTexto: varios campos con OR y minúsculas");
  assert(formulaTexto('x") , TRUE()', ["A"]).includes('\\")'), "formulaTexto: una comilla no rompe la fórmula");
  assert(formulaMes("2026-08", "Fecha") === 'DATETIME_FORMAT({Fecha},"YYYY-MM")="2026-08"', "formulaMes");
  assert(moverMes("2026-01", -1) === "2025-12" && moverMes("2026-12", 1) === "2027-01", "moverMes cruza el año");
  assert(mesValido("2026-13") === null && mesValido("2026-08") === "2026-08" && mesValido("x") === null, "mesValido");
  assert(mesActualEcuador(new Date("2026-12-01T03:00:00Z")) === "2026-11", "mesActualEcuador: a las 22:00 del 30-nov en Ecuador sigue siendo noviembre");
  assert(etiquetaMes("2026-08") === "Agosto 2026", "etiquetaMes");
  assert(cuentaEnTotal({ tipo: "factura", estado: "AUTORIZADO" }) && !cuentaEnTotal({ tipo: "factura", estado: "BORRADOR" }) &&
    !cuentaEnTotal({ tipo: "factura", estado: "ANULADA" }) && cuentaEnTotal({ tipo: "recibo", estado: "Vigente" }) &&
    !cuentaEnTotal({ tipo: "recibo", estado: "Anulado" }), "cuentaEnTotal: solo autorizado / vigente");

  // ── Doble de Airtable ───────────────────────────────────────────────────
  process.env.AIRTABLE_API_KEY = "fake-token-para-test";
  process.env.AIRTABLE_BASE_ID = "appFAKEBASE0001";
  const fetchOriginal = global.fetch;
  const formulas: Record<string, string[]> = {};
  const offsets: Record<string, Array<string | null>> = {};

  global.fetch = (async (input: string | URL) => {
    const url = new URL(String(input));
    const table = decodeURIComponent(url.pathname).split("/").filter(Boolean)[2];
    (formulas[table] ??= []).push(url.searchParams.get("filterByFormula") ?? "");
    (offsets[table] ??= []).push(url.searchParams.get("offset"));
    if (table === "Facturas Electrónicas") {
      // Navegar agosto: dos páginas (la 678 está en la segunda).
      if (!url.searchParams.get("offset") && (url.searchParams.get("filterByFormula") ?? "").includes("DATETIME_FORMAT")) {
        return json({ records: [{ id: "recOTRA", fields: { ...factura678.fields, "Número de Factura": "001-002-000000690", "Estado": "ANULADA" } }], offset: "pag2" });
      }
      return json({ records: [factura678] });
    }
    return json({ records: [] });
  }) as typeof fetch;

  // Buscar: la fórmula llega a Airtable; nada de "los últimos 100".
  const busqueda = await listarDocumentos({ grupo: "ventas", q: "001-002-000000678" });
  assert(busqueda.documentos.some((d) => d.numero === "001-002-000000678"), "Buscar 001-002-000000678: aparece");
  const fFac = formulas["Facturas Electrónicas"]?.[0] ?? "";
  assert(fFac.includes('SEARCH("001-002-000000678"') && fFac.includes("{Número de Factura}") && fFac.includes("{Cliente - Correo}"),
    "Buscar: la búsqueda la hace Airtable sobre número, nombre, cédula y correo");
  assert(fFac.includes('{Ambiente} = "PRODUCCIÓN"'), "Buscar: sin el interruptor, solo PRODUCCIÓN");
  for (const t of ["Recibos", "Proformas", "Notas de Crédito Electrónicas"]) {
    assert((formulas[t]?.[0] ?? "").includes("SEARCH("), `Buscar: también busca en ${t}`);
  }
  assert((formulas["Notas de Crédito Electrónicas"]?.[0] ?? "").includes("{Factura Modificada (Número)}"), "Buscar: la NC aparece al buscar la factura que corrige");
  assert(busqueda.mes === "" && busqueda.hayMas === false, "Buscar: sin mes y sin 'hay más'");

  // Navegar un mes: todas las páginas, y el total no suma la anulada.
  for (const k of Object.keys(formulas)) { formulas[k] = []; offsets[k] = []; }
  const agosto = await listarDocumentos({ grupo: "ventas", mes: "2026-08" });
  assert((formulas["Facturas Electrónicas"]?.[0] ?? "").includes('DATETIME_FORMAT({Fecha de Emisión},"YYYY-MM")="2026-08"'), "Navegar: pide el mes a Airtable");
  assert(offsets["Facturas Electrónicas"]?.[1] === "pag2", "Navegar: sigue a la segunda página");
  assert(agosto.documentos.some((d) => d.numero === "001-002-000000678"), "Navegar agosto: la 678 aparece (estaba en la página 2)");
  assert(agosto.suma === 120, "Navegar: el total cuenta la autorizada ($120) y no la anulada");
  assert(agosto.mes === "2026-08", "Navegar: devuelve el mes mostrado");

  const invalido = await listarDocumentos({ grupo: "proformas", mes: "2026-99" });
  assert(/^\d{4}-\d{2}$/.test(invalido.mes) && invalido.mes !== "2026-99", "Mes inválido: usa el mes actual");

  global.fetch = fetchOriginal;
  delete process.env.AIRTABLE_API_KEY;
  delete process.env.AIRTABLE_BASE_ID;

  if (fallos > 0) { console.error(`\n❌ documentos.busqueda678.test.ts — ${fallos} aserción(es) fallida(s)`); process.exit(1); }
  console.log("\n✅ documentos.busqueda678.test.ts — todos los asserts pasaron");
})();
