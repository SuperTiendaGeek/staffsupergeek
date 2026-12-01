import "server-only";

// Persistencia de recibos en Airtable — tabla "Recibos" (base SUPER GEEK ADM).
// Documento interno; se referencia POR NOMBRE.

import { formulaMes, formulaTexto } from "../documentos/busqueda";
import type { CrearReciboInput, ReciboRegistro, EstadoRecibo, LineaRecibo, OrigenRecibo } from "./types";
import { totalRecibo } from "./calculos";

const TABLE = "Recibos";

function getClient() {
  const token  = process.env.AIRTABLE_API_KEY?.trim();
  const baseId = process.env.AIRTABLE_BASE_ID?.trim();
  if (!token)  throw new Error("Falta AIRTABLE_API_KEY en .env.local.");
  if (!baseId) throw new Error("Falta AIRTABLE_BASE_ID en .env.local.");
  return {
    baseId,
    baseUrl: `https://api.airtable.com/v0/${baseId}`,
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" } as Record<string, string>,
  };
}

async function airtableRequest<T>(url: string, init?: RequestInit): Promise<T> {
  const client = getClient();
  const res = await fetch(url, { ...init, headers: { ...client.headers, ...(init?.headers ?? {}) }, cache: "no-store" });
  if (!res.ok) throw new Error(`Airtable ${TABLE} ${res.status}: ${await res.text()}`);
  return (await res.json()) as T;
}

function str(v: unknown): string {
  if (typeof v === "string") return v;
  if (Array.isArray(v) && typeof v[0] === "string") return v[0];
  if (v && typeof v === "object" && "name" in (v as Record<string, unknown>)) return String((v as { name: unknown }).name);
  return "";
}
function num(v: unknown): number {
  if (typeof v === "number") return v;
  const n = parseFloat(String(v));
  return Number.isFinite(n) ? n : 0;
}
function hasAtt(v: unknown): boolean { return Array.isArray(v) && v.length > 0; }

// ─── Numeración REC-000001 ───────────────────────────────────────────────────

async function siguienteNumeroRecibo(): Promise<{ numero: string; secuencial: number }> {
  const client = getClient();
  const params = new URLSearchParams({ "sort[0][field]": "Secuencial", "sort[0][direction]": "desc", maxRecords: "1", "fields[]": "Secuencial" });
  const data = await airtableRequest<{ records: Array<{ fields: { Secuencial?: number | string } }> }>(
    `${client.baseUrl}/${encodeURIComponent(TABLE)}?${params}`
  );
  const max = data.records.length ? num(data.records[0].fields["Secuencial"]) : 0;
  const sig = max + 1;
  return { numero: `REC-${String(sig).padStart(6, "0")}`, secuencial: sig };
}

// ─── Crear ───────────────────────────────────────────────────────────────────

export type ReciboCreado = { recordId: string; numero: string; total: number };

export async function crearRecibo(input: CrearReciboInput): Promise<ReciboCreado> {
  const client = getClient();
  const { numero, secuencial } = await siguienteNumeroRecibo();
  const total = totalRecibo(input.lineas);
  const fecha = new Date().toISOString().slice(0, 10);

  const fields: Record<string, unknown> = {
    "Número":         numero,
    "Secuencial":     secuencial,
    "Fecha":          fecha,
    "Estado":         "Vigente" as EstadoRecibo,
    "Cliente Nombre": input.cliente.razonSocial,
    "Total":          total,
    "Forma de Pago":  input.formaPago,
    // version 2: agrega "origen". Un recibo version 1 (mostrador) sigue
    // leyéndose igual — origen simplemente llega undefined.
    "Líneas JSON":    JSON.stringify({ version: 2, cliente: input.cliente, lineas: input.lineas, nota: input.nota ?? "", formaPago: input.formaPago, origen: input.origen ?? null, pagos: input.pagos ?? null }),
  };
  if (input.cliente.identificacion) fields["Cliente Identificación"] = input.cliente.identificacion;
  if (input.cliente.correo)         fields["Cliente Correo"] = input.cliente.correo;
  if (input.cliente.airtableId)     fields["Cliente"] = [input.cliente.airtableId];
  if (input.nota)                   fields["Nota"] = input.nota;
  // Gancho: vínculo al origen. Es lo que hace que la orden "sepa" que ya
  // tiene un documento de venta (campo inverso "Recibos") — base del bloqueo
  // cruzado en lib/facturacion/gancho/idempotencia.ts.
  if (input.origen?.tipo === "orden")     fields["Orden"]     = [input.origen.recordId];
  if (input.origen?.tipo === "operacion") fields["Operación"] = [input.origen.recordId];

  const data = await airtableRequest<{ id: string }>(
    `${client.baseUrl}/${encodeURIComponent(TABLE)}`,
    { method: "POST", body: JSON.stringify({ fields, typecast: true }) }
  );
  return { recordId: data.id, numero, total };
}

export async function adjuntarPdfRecibo(recordId: string, filename: string, base64: string): Promise<void> {
  const client = getClient();
  const url = `https://content.airtable.com/v0/${encodeURIComponent(client.baseId)}/${encodeURIComponent(recordId)}/${encodeURIComponent("PDF")}/uploadAttachment`;
  await airtableRequest(url, { method: "POST", body: JSON.stringify({ contentType: "application/pdf", file: base64, filename }) });
}

export type EstadoEfecto = "N/A" | "PENDIENTE" | "OK" | "ERROR";

export async function actualizarEfectosRecibo(recordId: string, campo: "Sincronización Inventario" | "Movimiento Contable", estado: EstadoEfecto, detalle?: string): Promise<void> {
  const client = getClient();
  const fields: Record<string, unknown> = { [campo]: estado };
  if (detalle !== undefined) fields[campo === "Sincronización Inventario" ? "Error Inventario" : "Error Contable"] = detalle;
  await airtableRequest(
    `${client.baseUrl}/${encodeURIComponent(TABLE)}/${encodeURIComponent(recordId)}`,
    { method: "PATCH", body: JSON.stringify({ fields, typecast: true }) }
  );
}

export async function marcarReciboAnulado(recordId: string): Promise<void> {
  const client = getClient();
  await airtableRequest(
    `${client.baseUrl}/${encodeURIComponent(TABLE)}/${encodeURIComponent(recordId)}`,
    { method: "PATCH", body: JSON.stringify({ fields: { "Estado": "Anulado" }, typecast: true }) }
  );
}

// ─── Listar / obtener ────────────────────────────────────────────────────────

export type FiltrosRecibo = { cliente?: string; numero?: string; estado?: string; pageSize?: number; offset?: string; texto?: string; mes?: string };
export type ListadoRecibos = { recibos: ReciboRegistro[]; offset?: string };

export async function listarRecibos(filtros: FiltrosRecibo = {}): Promise<ListadoRecibos> {
  const client = getClient();
  const conditions: string[] = [];
  if (filtros.estado)  conditions.push(`{Estado} = "${filtros.estado}"`);
  if (filtros.numero)  conditions.push(`SEARCH("${filtros.numero.replace(/"/g, '\\"')}",{Número})`);
  if (filtros.cliente) conditions.push(`OR(SEARCH("${filtros.cliente.replace(/"/g, '\\"').toLowerCase()}",LOWER({Cliente Nombre})),SEARCH("${filtros.cliente.replace(/"/g, '\\"')}",{Cliente Identificación}))`);
  if (filtros.texto?.trim()) conditions.push(formulaTexto(filtros.texto, ["Número", "Cliente Nombre", "Cliente Identificación", "Cliente Correo"]));
  if (filtros.mes) conditions.push(formulaMes(filtros.mes, "Fecha"));
  const formula = conditions.length === 0 ? "" : conditions.length === 1 ? conditions[0] : `AND(${conditions.join(",")})`;

  const params = new URLSearchParams({ "sort[0][field]": "Secuencial", "sort[0][direction]": "desc", pageSize: String(Math.min(filtros.pageSize ?? 50, 100)) });
  if (formula)        params.set("filterByFormula", formula);
  if (filtros.offset) params.set("offset", filtros.offset);
  for (const f of ["Número", "Fecha", "Estado", "Cliente Nombre", "Cliente Identificación", "Total", "Forma de Pago", "PDF", "Sincronización Inventario", "Error Inventario"]) params.append("fields[]", f);

  const data = await airtableRequest<{ records: Array<{ id: string; fields: Record<string, unknown> }>; offset?: string }>(
    `${client.baseUrl}/${encodeURIComponent(TABLE)}?${params}`
  );
  const recibos: ReciboRegistro[] = (data.records ?? []).map((r) => ({
    recordId:              r.id,
    numero:                str(r.fields["Número"]),
    fecha:                 str(r.fields["Fecha"]),
    estado:                (str(r.fields["Estado"]) || "Vigente") as EstadoRecibo,
    clienteNombre:         str(r.fields["Cliente Nombre"]),
    clienteIdentificacion: str(r.fields["Cliente Identificación"]),
    total:                 num(r.fields["Total"]),
    formaPago:             str(r.fields["Forma de Pago"]),
    tienePdf:              hasAtt(r.fields["PDF"]),
    sincronizacionInventario: str(r.fields["Sincronización Inventario"]) || "N/A",
    errorInventario:       str(r.fields["Error Inventario"]),
  }));
  return { recibos, offset: data.offset };
}

export type ReciboCompleto = {
  recordId: string; numero: string; fecha: string; estado: string; total: number;
  formaPago: string; clienteRecordId?: string; lineas: LineaRecibo[]; pdfUrl?: string;
  clienteNombre: string; clienteIdentificacion: string; nota: string;
  /** Orden/operación de la que salió (null en recibos de mostrador). */
  origen: OrigenRecibo | null;
  /** Inverso "Movimientos Financieros" — lo usa la anulación para revertir
   *  exactamente lo que este recibo registró, ni un centavo más. */
  movimientoIds: string[];
  /** Estado del descargo de inventario (punto 10a: reintento). */
  sincronizacionInventario: string;
  errorInventario: string;
  /** createdTime de Airtable. */
  creadoEn?: string;
};

export async function obtenerReciboPorId(recordId: string): Promise<ReciboCompleto | null> {
  const client = getClient();
  const data = await airtableRequest<{ fields: Record<string, unknown>; createdTime?: string }>(
    `${client.baseUrl}/${encodeURIComponent(TABLE)}/${encodeURIComponent(recordId)}`
  ).catch(() => null);
  if (!data) return null;
  const pdf = data.fields["PDF"];
  const pdfUrl = Array.isArray(pdf) && pdf[0] && typeof (pdf[0] as { url?: unknown }).url === "string" ? (pdf[0] as { url: string }).url : undefined;
  const cli = data.fields["Cliente"];
  const clienteRecordId = Array.isArray(cli) && typeof cli[0] === "string" ? cli[0] : undefined;
  // El cliente y la nota viven dentro del "Líneas JSON" que se guardó al crear
  // el recibo (ver crearRecibo); es la fuente confiable para la impresión.
  let lineas: LineaRecibo[] = [];
  let clienteNombre = "";
  let clienteIdentificacion = "";
  let nota = "";
  let origen: OrigenRecibo | null = null;
  try {
    const parsed = JSON.parse(str(data.fields["Líneas JSON"]) || "{}");
    lineas = Array.isArray(parsed?.lineas) ? parsed.lineas : [];
    if (parsed?.cliente && typeof parsed.cliente === "object") {
      clienteNombre = typeof parsed.cliente.razonSocial === "string" ? parsed.cliente.razonSocial : "";
      clienteIdentificacion = typeof parsed.cliente.identificacion === "string" ? parsed.cliente.identificacion : "";
    }
    nota = typeof parsed?.nota === "string" ? parsed.nota : "";
    if (parsed?.origen && (parsed.origen.tipo === "orden" || parsed.origen.tipo === "operacion") && typeof parsed.origen.recordId === "string") {
      origen = { tipo: parsed.origen.tipo, recordId: parsed.origen.recordId };
    }
  } catch { /* ignore */ }

  // Respaldo: si el JSON viniera sin origen (recibo version 1 creado antes de
  // este cambio, o JSON corrupto), los campos de link siguen siendo la verdad.
  if (!origen) {
    const ordenLink = data.fields["Orden"];
    const operacionLink = data.fields["Operación"];
    if (Array.isArray(ordenLink) && typeof ordenLink[0] === "string") origen = { tipo: "orden", recordId: ordenLink[0] };
    else if (Array.isArray(operacionLink) && typeof operacionLink[0] === "string") origen = { tipo: "operacion", recordId: operacionLink[0] };
  }

  const movs = data.fields["Movimientos Financieros"];
  const movimientoIds = Array.isArray(movs) ? movs.filter((m): m is string => typeof m === "string") : [];
  return {
    recordId, numero: str(data.fields["Número"]), fecha: str(data.fields["Fecha"]),
    estado: str(data.fields["Estado"]), total: num(data.fields["Total"]),
    formaPago: str(data.fields["Forma de Pago"]) || "01", clienteRecordId, lineas, pdfUrl,
    clienteNombre, clienteIdentificacion, nota, origen, movimientoIds,
    sincronizacionInventario: str(data.fields["Sincronización Inventario"]) || "N/A",
    errorInventario: str(data.fields["Error Inventario"]),
    creadoEn: data.createdTime,
  };
}
