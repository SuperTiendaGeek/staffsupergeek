import "server-only";

import { obtenerNotaCreditoPorId } from "../notaCredito/airtable";
import { revisarNotasCreditoParaAnulacion, type RevisionAnulacion } from "./notas-credito";

// Lecturas/escrituras de anulación sobre la tabla "Facturas Electrónicas".
// Módulo propio para no tocar airtable/facturas.ts (en producción). El estado
// de anulación vive en campos NUEVOS de esa tabla: "Estado Anulación" y
// "Fecha Solicitud Anulación". La factura en sí solo pasa a Estado="ANULADA"
// cuando el usuario confirma que el SRI la anuló.

const TABLE = "Facturas Electrónicas";

function getClient() {
  const token  = process.env.AIRTABLE_API_KEY?.trim();
  const baseId = process.env.AIRTABLE_BASE_ID?.trim();
  if (!token)  throw new Error("Falta AIRTABLE_API_KEY en .env.local.");
  if (!baseId) throw new Error("Falta AIRTABLE_BASE_ID en .env.local.");
  return { baseUrl: `https://api.airtable.com/v0/${baseId}`, headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" } as Record<string, string> };
}
async function req<T>(url: string, init?: RequestInit): Promise<T> {
  const c = getClient();
  const res = await fetch(url, { ...init, headers: { ...c.headers, ...(init?.headers ?? {}) }, cache: "no-store" });
  if (!res.ok) throw new Error(`Airtable ${TABLE} ${res.status}: ${await res.text()}`);
  return (await res.json()) as T;
}
function str(v: unknown): string {
  if (typeof v === "string") return v;
  if (Array.isArray(v) && typeof v[0] === "string") return v[0];
  if (v && typeof v === "object" && "name" in (v as Record<string, unknown>)) return String((v as { name: unknown }).name);
  return "";
}
function num(v: unknown): number { const n = typeof v === "number" ? v : parseFloat(String(v)); return Number.isFinite(n) ? n : 0; }

export type EstadoAnulacion = "Solicitada" | "Anulada" | "Rechazada";

export async function actualizarEstadoAnulacion(recordId: string, estado: EstadoAnulacion, extra?: Record<string, unknown>): Promise<void> {
  const c = getClient();
  await req(`${c.baseUrl}/${encodeURIComponent(TABLE)}/${encodeURIComponent(recordId)}`, {
    method: "PATCH", body: JSON.stringify({ fields: { "Estado Anulación": estado, ...(extra ?? {}) }, typecast: true }),
  });
}

async function revisarNotasVinculadas(valor: unknown): Promise<RevisionAnulacion> {
  // Airtable omite el campo cuando el vínculo está vacío.
  if (valor === undefined) return revisarNotasCreditoParaAnulacion([]);
  if (!Array.isArray(valor) || valor.some((id) => typeof id !== "string" || !id.trim())) {
    return revisarNotasCreditoParaAnulacion(null);
  }
  const notas = await Promise.all([...new Set(valor as string[])].map((id) => obtenerNotaCreditoPorId(id).catch(() => null)));
  return revisarNotasCreditoParaAnulacion(notas);
}

/** Lectura fresca antes de solicitar/confirmar; cualquier fallo cierra la anulación. */
export async function revisarAnulacionFactura(recordId: string): Promise<RevisionAnulacion> {
  try {
    const c = getClient();
    const data = await req<{ fields: Record<string, unknown> }>(`${c.baseUrl}/${encodeURIComponent(TABLE)}/${encodeURIComponent(recordId)}`);
    if (!data.fields || typeof data.fields !== "object" || Array.isArray(data.fields)) throw new Error("Factura sin campos");
    return await revisarNotasVinculadas(data.fields["Notas de Crédito Electrónicas"]);
  } catch {
    return revisarNotasCreditoParaAnulacion(null);
  }
}

/** Retirar no es un rechazo del SRI y no modifica la factura ni sus reversos. */
export async function retirarSolicitudAnulacion(recordId: string): Promise<boolean> {
  const c = getClient();
  const url = `${c.baseUrl}/${encodeURIComponent(TABLE)}/${encodeURIComponent(recordId)}`;
  const data = await req<{ fields: Record<string, unknown> }>(url);
  if (str(data.fields["Estado Anulación"]) !== "Solicitada" || str(data.fields.Estado) !== "AUTORIZADO") return false;
  await req(url, {
    method: "PATCH",
    body: JSON.stringify({ fields: { "Estado Anulación": null, "Fecha Solicitud Anulación": null } }),
  });
  return true;
}

// Listado de anulaciones solicitadas (pendientes de confirmar en el SRI).
export type AnulacionPendiente = {
  recordId: string; numeroFactura: string; fechaEmision: string; clienteNombre: string;
  clienteIdentificacion: string; total: number; fechaSolicitud: string;
  revisionAnulacion: RevisionAnulacion;
};

export async function listarSolicitudesAnulacion(): Promise<AnulacionPendiente[]> {
  const c = getClient();
  const params = new URLSearchParams({
    filterByFormula: `{Estado Anulación}="Solicitada"`,
    "sort[0][field]": "Fecha de Emisión", "sort[0][direction]": "asc", pageSize: "100",
  });
  for (const f of ["Número de Factura", "Fecha de Emisión", "Cliente - Nombre", "Cliente - Identificación", "Total", "Fecha Solicitud Anulación", "Notas de Crédito Electrónicas"]) params.append("fields[]", f);
  const data = await req<{ records: Array<{ id: string; fields: Record<string, unknown> }> }>(`${c.baseUrl}/${encodeURIComponent(TABLE)}?${params}`);
  return Promise.all((data.records ?? []).map(async (r) => ({
    recordId: r.id,
    numeroFactura: str(r.fields["Número de Factura"]),
    fechaEmision: str(r.fields["Fecha de Emisión"]),
    clienteNombre: str(r.fields["Cliente - Nombre"]),
    clienteIdentificacion: str(r.fields["Cliente - Identificación"]),
    total: num(r.fields["Total"]),
    fechaSolicitud: str(r.fields["Fecha Solicitud Anulación"]),
    revisionAnulacion: await revisarNotasVinculadas(r.fields["Notas de Crédito Electrónicas"]),
  })));
}
