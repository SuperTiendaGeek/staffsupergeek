import "server-only";

// Combinador de los cuatro listados en un solo DocumentoResumen[] para la
// pantalla única. Solo invoca los listados de cada módulo y proyecta el
// resultado.
//
// Dos modos:
//   · Navegar (sin q): el grupo pedido (ventas = facturas + recibos,
//     proformas o notas de crédito) de UN mes completo, todas sus páginas.
//   · Buscar (con q): universal, trasciende los chips. La búsqueda la hace
//     Airtable con una fórmula sobre TODOS los registros (nombre, cédula/RUC,
//     correo o número). Antes se traían los 100 más recientes de cada tipo y
//     se filtraba en memoria: la factura 001-002-000000678 "no existía".
//     Ver busqueda.ts.

import { listarFacturas }      from "@/lib/facturacion/airtable/facturas";
import { listarRecibos }       from "@/lib/facturacion/recibos/airtable";
import { listarProformas }     from "@/lib/facturacion/proformas/airtable";
import { listarNotasCredito }  from "@/lib/facturacion/notaCredito/airtable";
import { cuentaEnTotal, mesActualEcuador, mesValido, normalizarBusqueda } from "./busqueda";
import type { DocumentoResumen, ListadoDocumentos, OpcionesListado } from "./tipos";

const PAGE        = 100;  // máximo de Airtable por página
const MAX_PAGINAS = 10;   // tope de seguridad al traer un mes completo (1.000 por tipo)

type Filtro = { texto?: string; mes?: string };
type Pagina = { docs: DocumentoResumen[]; offset?: string };
type Fuente = (f: Filtro, offset?: string) => Promise<Pagina>;

// ─── Fuentes (proyección a DocumentoResumen) ─────────────────────────────────

const facturas = (incluirPruebas: boolean): Fuente => async (f, offset) => {
  const r = await listarFacturas({
    pageSize: PAGE, offset, ...f,
    ...(incluirPruebas ? {} : { ambiente: "PRODUCCIÓN" }),
  });
  return {
    offset: r.offset,
    docs: r.facturas
      .filter((x) => !(x.estado === "BORRADOR" && x.borradorConsumido))
      .map((x): DocumentoResumen => ({
        tipo: "factura",
        recordId: x.recordId,
        numero: x.numeroFactura,
        fecha: x.fechaEmision,
        clienteNombre: x.clienteNombre,
        clienteIdentificacion: x.clienteIdentificacion,
        clienteCorreo: x.clienteCorreo,
        total: x.total,
        estado: x.estado,
        ambiente: x.ambiente,
        claveAcceso: x.claveAcceso,
        tieneXml: x.tieneXml,
        tieneRide: x.tieneRide,
        tienePdf: x.tieneRide,      // el RIDE es el PDF de la factura
        numeroDocModificado: "",
      })),
  };
};

const recibos: Fuente = async (f, offset) => {
  const r = await listarRecibos({ pageSize: PAGE, offset, ...f });
  return {
    offset: r.offset,
    docs: r.recibos.map((x): DocumentoResumen => ({
      tipo: "recibo",
      recordId: x.recordId,
      numero: x.numero,
      fecha: x.fecha,
      clienteNombre: x.clienteNombre,
      clienteIdentificacion: x.clienteIdentificacion,
      clienteCorreo: "",
      total: x.total,
      estado: x.estado,
      ambiente: "",
      claveAcceso: "",
      tieneXml: false,
      tieneRide: false,
      tienePdf: x.tienePdf,
      numeroDocModificado: "",
    })),
  };
};

const proformas: Fuente = async (f, offset) => {
  const r = await listarProformas({ pageSize: PAGE, offset, ...f });
  return {
    offset: r.offset,
    docs: r.proformas.map((x): DocumentoResumen => ({
      tipo: "proforma",
      recordId: x.recordId,
      numero: x.numero,
      fecha: x.fecha,
      clienteNombre: x.clienteNombre,
      clienteIdentificacion: x.clienteIdentificacion,
      clienteCorreo: "",
      total: x.total,
      estado: x.estado,
      ambiente: "",
      claveAcceso: "",
      tieneXml: false,
      tieneRide: false,
      tienePdf: x.tienePdf,
      numeroDocModificado: "",
    })),
  };
};

// listarNotasCredito no filtra por ambiente: se filtra aquí, en memoria.
const notasCredito = (incluirPruebas: boolean): Fuente => async (f, offset) => {
  const r = await listarNotasCredito({ pageSize: PAGE, offset, ...f });
  return {
    offset: r.offset,
    docs: r.notas
      .filter((n) => incluirPruebas || n.ambiente === "PRODUCCIÓN")
      .map((n): DocumentoResumen => ({
        tipo: "notaCredito",
        recordId: n.recordId,
        numero: n.numeroNotaCredito,
        fecha: n.fechaEmision,
        clienteNombre: n.clienteNombre,
        clienteIdentificacion: n.clienteIdentificacion,
        clienteCorreo: n.clienteCorreo,
        total: n.total,
        estado: n.estado,
        ambiente: n.ambiente,
        claveAcceso: n.claveAcceso,
        tieneXml: n.tieneXml,
        tieneRide: n.tieneRide,
        tienePdf: n.tieneRide,
        numeroDocModificado: n.numeroFacturaModificada,
      })),
  };
};

/** Todas las páginas de un filtro (un mes cabe de sobra en el tope). */
async function todas(fuente: Fuente, f: Filtro): Promise<DocumentoResumen[]> {
  const out: DocumentoResumen[] = [];
  let offset: string | undefined;
  for (let i = 0; i < MAX_PAGINAS; i++) {
    const p = await fuente(f, offset);
    out.push(...p.docs);
    if (!p.offset) break;
    offset = p.offset;
  }
  return out;
}

// ─── Orden ───────────────────────────────────────────────────────────────────

// doc.fecha guarda solo el día: los del mismo día se desempatan por número
// descendente como TEXTO (los cuatro tipos tienen formatos distintos; dentro
// de un tipo el secuencial va con ceros a la izquierda y ordena bien).
const porFechaDesc = (a: DocumentoResumen, b: DocumentoResumen) => {
  if (a.fecha !== b.fecha) return a.fecha < b.fecha ? 1 : -1;
  return a.numero < b.numero ? 1 : a.numero > b.numero ? -1 : 0;
};

// ─── API pública ─────────────────────────────────────────────────────────────

export async function listarDocumentos(opts: OpcionesListado): Promise<ListadoDocumentos> {
  const q = normalizarBusqueda(opts.q);
  // Defecto: false → solo PRODUCCIÓN. Proformas y recibos no tienen Ambiente.
  const incluirPruebas = opts.incluirPruebas === true;

  if (q) {
    // Una página por tipo: con el filtro en Airtable las coincidencias son
    // pocas; si un tipo tiene más de 100, se avisa para afinar la búsqueda.
    const paginas = await Promise.all([
      facturas(incluirPruebas)({ texto: q }),
      recibos({ texto: q }),
      proformas({ texto: q }),
      notasCredito(incluirPruebas)({ texto: q }),
    ]);
    const documentos = paginas.flatMap((p) => p.docs).sort(porFechaDesc);
    return { documentos, suma: sumar(documentos), mes: "", hayMas: paginas.some((p) => !!p.offset) };
  }

  const mes = mesValido(opts.mes) ?? mesActualEcuador();
  const fuentes: Fuente[] =
    opts.grupo === "ventas"    ? [facturas(incluirPruebas), recibos] :
    opts.grupo === "proformas" ? [proformas] :
                                 [notasCredito(incluirPruebas)];
  const listas = await Promise.all(fuentes.map((f) => todas(f, { mes })));
  const documentos = listas.flat().sort(porFechaDesc);
  return { documentos, suma: sumar(documentos), mes, hayMas: false };
}

function sumar(docs: DocumentoResumen[]): number {
  return Math.round(docs.filter(cuentaEnTotal).reduce((s, d) => s + d.total, 0) * 100) / 100;
}
