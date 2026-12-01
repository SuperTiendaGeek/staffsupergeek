// Búsqueda y navegación por mes de la pantalla de Facturación. Puro: sin red,
// sin Airtable, se puede usar en el servidor y en la pantalla.
//
// ─── Por qué existe (factura 001-002-000000678, 1-dic-2026) ─────────────────
//
// El buscador traía los 100 documentos más recientes de cada tipo y filtraba
// en memoria: una factura más vieja que esas 100 "no existía" aunque estuviera
// en Airtable. Y sin buscar, la pantalla mostraba solo los últimos 50, sin
// forma de llegar a los anteriores. Ahora:
//   · buscar = una fórmula en Airtable sobre TODOS los registros;
//   · navegar = un mes completo, con flechas para ir hacia atrás.

/** Escapa un texto para meterlo entre comillas dobles en una fórmula de Airtable. */
export function escaparFormula(texto: string): string {
  return texto.replace(/\\/g, "\\\\").replace(/"/g, '\\"');
}

/** Normaliza lo que se escribe en el buscador: sin espacios de más, en minúsculas. */
export function normalizarBusqueda(q: string | null | undefined): string {
  return (q ?? "").trim().replace(/\s+/g, " ").toLowerCase();
}

/**
 * Fórmula que encuentra `q` dentro de cualquiera de los campos, sin importar
 * mayúsculas. `&""` convierte a texto los campos vacíos o numéricos, para que
 * LOWER() nunca reciba algo que no sea texto.
 */
export function formulaTexto(q: string, campos: readonly string[]): string {
  const t = escaparFormula(normalizarBusqueda(q));
  const partes = campos.map((c) => `SEARCH("${t}",LOWER({${c}}&""))`);
  return partes.length === 1 ? partes[0] : `OR(${partes.join(",")})`;
}

// ─── Mes ─────────────────────────────────────────────────────────────────────

const RE_MES = /^(\d{4})-(0[1-9]|1[0-2])$/;

/** "aaaa-mm" válido o null. */
export function mesValido(mes: string | null | undefined): string | null {
  return mes && RE_MES.test(mes) ? mes : null;
}

/** Mes actual en Ecuador (UTC-5 fijo, sin horario de verano). */
export function mesActualEcuador(ahora: Date = new Date()): string {
  const ec = new Date(ahora.getTime() - 5 * 60 * 60 * 1000);
  return `${ec.getUTCFullYear()}-${String(ec.getUTCMonth() + 1).padStart(2, "0")}`;
}

/** Suma (o resta) meses a un "aaaa-mm". */
export function moverMes(mes: string, delta: number): string {
  const [a, m] = mes.split("-").map(Number);
  const total = a * 12 + (m - 1) + delta;
  return `${Math.floor(total / 12)}-${String((total % 12) + 1).padStart(2, "0")}`;
}

/** Fórmula: el campo de fecha cae en ese mes. Comparación de texto exacta, sin zona horaria. */
export function formulaMes(mes: string, campoFecha: string): string {
  return `DATETIME_FORMAT({${campoFecha}},"YYYY-MM")="${escaparFormula(mes)}"`;
}

const MESES = ["Enero", "Febrero", "Marzo", "Abril", "Mayo", "Junio", "Julio", "Agosto", "Septiembre", "Octubre", "Noviembre", "Diciembre"];

/** "2026-11" → "Noviembre 2026". */
export function etiquetaMes(mes: string): string {
  const [a, m] = mes.split("-").map(Number);
  return `${MESES[m - 1] ?? mes} ${a}`;
}

// ─── Total ───────────────────────────────────────────────────────────────────

/**
 * ¿Cuenta en el total? Solo lo que tiene valor: facturas y notas de crédito
 * AUTORIZADAS, recibos y proformas vigentes. Antes se sumaban también
 * borradores, devueltas y anuladas, y el total no significaba nada.
 */
export function cuentaEnTotal(doc: { tipo: string; estado: string }): boolean {
  const e = doc.estado.trim().toUpperCase();
  if (doc.tipo === "factura" || doc.tipo === "notaCredito") return e === "AUTORIZADO";
  return e === "VIGENTE";
}
