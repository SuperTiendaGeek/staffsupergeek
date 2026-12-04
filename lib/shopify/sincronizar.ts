// Shopify — reglas puras de la SINCRONIZACIÓN portal → Shopify. Sin red;
// pruebas en __tests__/sincronizar.test.ts.
//
// Decisiones del dueño:
//   30-nov  El PORTAL manda en stock y en precio; Shopify solo refleja. El
//           stock va a la sucursal Otavalo; las demás no se tocan. Agotado =
//           stock 0 con el anuncio activo y la compra bloqueada.
//   4-dic   Shopify es una VITRINA: muestra lo que de verdad hay para vender.
//           Una inspección pendiente, la falta de firma, "En revisión" o la
//           falta de precio NO lo esconden (caso ACC-000034). La inspección
//           sigue siendo obligatoria para FACTURAR y ENTREGAR (item-venta.ts):
//           una compra en la web es un apartado pagado, no una entrega.
//
// Qué unidades cuentan (stockParaShopify):
//   · Están en la tienda según el libro: "Recibido" y no "Pieza en espera"
//     (la misma regla que llena el Kardex, unidadesEnLibro en kardex.ts).
//   · Son mercadería que se puede prometer a un cliente
//     (evaluarDisponibilidadComercial: no vendida/dada de baja, sin novedad
//     abierta ni perdida, sin veredicto de revisión que bloquee, no uso local).
//   · Menos lo ya apartado (unidadesLibres). Licencias digitales: aparte.
// Guardas: si el Kardex no cuadra con el registro, el stock NO se cambia; si
// Shopify tiene pedidos web sin registrar en el portal, el stock NO se sube.

import { evaluarDisponibilidadComercial } from "@/lib/shipping-v2/item-comercial";
import { unidadViva } from "@/lib/shipping-v2/publicaciones";
import { unidadesLibres } from "@/lib/shipping-v2/unidades";

export type RegistroPortalShopify = {
  id: string;
  sku: string;
  estado: string;
  estadoRevision: string;
  categoria: string;
  usoLocal: boolean;
  cantidad: number | null;
  cantidadReservada: number | null;
  reservado: boolean;
  recibido: boolean;
  requiereInspeccion: boolean;
  inspeccionFirmada: boolean;
  precio: number | null;
  fechaRegistro?: string;
};

export type VarianteParaSincronizar = {
  id: string;
  inventarioId: string;
  precio: number | null;
  vendeSinStock: boolean;
  controlaStock: boolean;
  /** Disponible en la sucursal Otavalo; null = el artículo no está activado en esa sucursal. */
  enTienda: number | null;
  /** Comprometidas en Otavalo: pedidos web todavía sin despachar. */
  comprometidas: number;
  /** Disponible en las demás sucursales (no se toca). */
  enOtras: number;
};

export type VinculoParaSincronizar = {
  sku: string;
  publicacionId: string;
  productoId: string;
  estadoProducto: string;
  variantes: VarianteParaSincronizar[];
};

export type PlanSincronizacion = {
  sku: string;
  publicacionId: string;
  productoId: string;
  /** Si no se sincroniza, el motivo. */
  omitido?: string;
  portal: { stock: number; precio: number | null };
  shopify: { stock: number | null; precio: number | null };
  precio?: { varianteId: string; de: number | null; a: number };
  /** Apagar "Continuar vendiendo cuando esté agotado" y controlar el stock. */
  bloquearSinStock?: { varianteId: string };
  stock?: { inventarioId: string; de: number | null; a: number; activar: boolean };
  avisos: string[];
};

const LICENCIA = "licencia digital";

function normal(t: string) {
  return String(t ?? "").normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().trim();
}

/** Unidades del registro que están en la tienda según el libro (= lo que el Kardex debe tener de saldo). */
export function unidadesEnTienda(r: Pick<RegistroPortalShopify, "recibido" | "estado" | "cantidad">): number {
  if (!r.recibido || normal(r.estado) === "pieza en espera") return 0;
  const c = Number(r.cantidad ?? 0);
  return c > 0 ? Math.round(c) : 0;
}

/** ¿Este registro aporta stock a Shopify? (no mira inspección, firma, "En revisión" ni precio) */
export function cuentaParaShopify(r: RegistroPortalShopify): boolean {
  if (normal(r.categoria) === LICENCIA) return false;
  if (unidadesEnTienda(r) < 1) return false;
  return evaluarDisponibilidadComercial({ estado: r.estado, estadoRevision: r.estadoRevision, usoLocal: r.usoLocal }).apartable;
}

function libres(r: RegistroPortalShopify) {
  return Math.min(unidadesEnTienda(r), unidadesLibres({ cantidad: r.cantidad, cantidadReservada: r.cantidadReservada, reservado: r.reservado }));
}

function porAntiguedad(a: RegistroPortalShopify, b: RegistroPortalShopify) {
  return String(a.fechaRegistro ?? "").localeCompare(String(b.fechaRegistro ?? "")) || a.id.localeCompare(b.id);
}

export type ResumenPortal = {
  stock: number;
  precio: number | null;
  preciosDistintos: boolean;
  /** Unidades que se publican aunque su inspección no está firmada. */
  sinInspeccion: number;
  /** Registros que aportan stock (para comparar con el Kardex). */
  contados: RegistroPortalShopify[];
};

/** Stock y precio del SKU en el portal. El precio es aparte: un registro sin precio igual aporta stock. */
export function resumenPortal(registros: RegistroPortalShopify[]): ResumenPortal {
  const contados = registros.filter(cuentaParaShopify).sort(porAntiguedad);
  const conLibres = contados.filter((r) => libres(r) > 0);
  const stock = conLibres.reduce((s, r) => s + libres(r), 0);
  const sinInspeccion = conLibres.filter((r) => r.requiereInspeccion && !r.inspeccionFirmada).reduce((s, r) => s + libres(r), 0);
  // Precio: el del lote que se vende primero (el más antiguo con unidades libres y precio);
  // si no hay, el del registro vivo más reciente con precio.
  let precio = conLibres.find((r) => (r.precio ?? 0) > 0)?.precio ?? null;
  if (precio === null) {
    const vivos = registros.filter((r) => unidadViva({ estado: r.estado }) && (r.precio ?? 0) > 0).sort(porAntiguedad);
    precio = vivos.length ? vivos[vivos.length - 1].precio : null;
  }
  const precios = new Set(conLibres.map((r) => r.precio).filter((p) => (p ?? 0) > 0));
  return { stock, precio, preciosDistintos: precios.size > 1, sinInspeccion, contados };
}

/** Registros cuyo saldo en el Kardex no coincide con lo que dice el registro. */
export function kardexNoCuadra(contados: RegistroPortalShopify[], saldos: ReadonlyMap<string, number>): Array<{ id: string; kardex: number; registro: number }> {
  return contados
    .map((r) => ({ id: r.id, kardex: saldos.get(r.id) ?? 0, registro: unidadesEnTienda(r) }))
    .filter((x) => x.kardex !== x.registro);
}

function dinero(v: number | null) {
  return v === null ? "—" : `$${Number.isInteger(v) ? v : v.toFixed(2)}`;
}

export function planSincronizacion(
  vinculo: VinculoParaSincronizar,
  registros: RegistroPortalShopify[],
  /** Saldo del Kardex por registro. Si se pasa, el stock solo se cambia cuando el Kardex cuadra. */
  saldosKardex?: ReadonlyMap<string, number>
): PlanSincronizacion {
  const resumen = resumenPortal(registros);
  const variante = vinculo.variantes.length === 1 ? vinculo.variantes[0] : undefined;
  const base: PlanSincronizacion = {
    sku: vinculo.sku,
    publicacionId: vinculo.publicacionId,
    productoId: vinculo.productoId,
    portal: { stock: resumen.stock, precio: resumen.precio },
    shopify: {
      stock: vinculo.variantes.some((v) => v.enTienda !== null) ? vinculo.variantes.reduce((s, v) => s + (v.enTienda ?? 0), 0) : null,
      precio: variante?.precio ?? null,
    },
    avisos: [],
  };
  if (!registros.length) return { ...base, omitido: "Ya no existe en el portal." };
  if (registros.every((r) => normal(r.categoria) === LICENCIA)) return { ...base, omitido: "Licencia digital: se sincroniza aparte (por sus unidades DIG)." };
  if (!vinculo.variantes.length) return { ...base, omitido: "El vínculo no tiene variantes." };
  if (!variante) return { ...base, omitido: `Tiene ${vinculo.variantes.length} variantes: falta repartir el stock por variante en el portal.` };
  if (vinculo.estadoProducto === "ARCHIVED") return { ...base, omitido: "Archivado en Shopify: no se toca." };

  const plan: PlanSincronizacion = { ...base, avisos: [] };

  // Precio (aparte del stock).
  if (resumen.precio === null) plan.avisos.push("Sin precio de venta en el portal: el precio de Shopify no se toca.");
  else if (variante.precio === null || Math.abs(variante.precio - resumen.precio) > 0.009) plan.precio = { varianteId: variante.id, de: variante.precio, a: resumen.precio };
  if (resumen.preciosDistintos) plan.avisos.push("Los lotes del portal tienen precios distintos: va el del más antiguo.");

  // La compra en Shopify siempre se bloquea con stock 0.
  if (variante.vendeSinStock || !variante.controlaStock) plan.bloquearSinStock = { varianteId: variante.id };

  // Stock.
  const descuadres = saldosKardex ? kardexNoCuadra(resumen.contados, saldosKardex) : [];
  if (!variante.inventarioId) {
    plan.avisos.push("Sin inventario en Shopify: el stock no se toca.");
  } else if (descuadres.length) {
    plan.avisos.push(`El Kardex no cuadra con el registro (${descuadres.map((d) => `Kardex ${d.kardex} / registro ${d.registro}`).join("; ")}): el stock no se cambia hasta revisarlo.`);
  } else if (variante.enTienda === null || variante.enTienda !== resumen.stock) {
    const sube = variante.enTienda !== null && resumen.stock > variante.enTienda;
    if (sube && variante.comprometidas > 0) {
      // Un pedido web sin registrar en el portal: subir el stock lo volvería a vender.
      plan.avisos.push(`Shopify tiene ${variante.comprometidas} pedido(s) web sin despachar: el stock no se sube hasta registrarlos en el portal.`);
    } else {
      plan.stock = { inventarioId: variante.inventarioId, de: variante.enTienda, a: resumen.stock, activar: variante.enTienda === null };
    }
  }
  if (resumen.sinInspeccion > 0) plan.avisos.push(`${resumen.sinInspeccion} sin inspección firmada: se publican; se revisan antes de entregar.`);
  if (variante.enOtras > 0) plan.avisos.push(`Tiene ${variante.enOtras} en otra sucursal de Shopify (no se toca).`);
  return plan;
}

export function hayCambios(plan: PlanSincronizacion): boolean {
  return !plan.omitido && Boolean(plan.precio || plan.bloquearSinStock || plan.stock);
}

/** "Precio $25 → $15 · Stock 3 → 1 · Bloquear venta sin stock" */
export function describirCambios(plan: PlanSincronizacion): string[] {
  const lista: string[] = [];
  if (plan.precio) lista.push(`Precio ${dinero(plan.precio.de)} → ${dinero(plan.precio.a)}`);
  if (plan.stock) lista.push(`Stock ${plan.stock.de ?? "—"} → ${plan.stock.a}`);
  if (plan.bloquearSinStock) lista.push("Bloquear venta sin stock");
  return lista;
}
