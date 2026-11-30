// Shopify — reglas puras de la SINCRONIZACIÓN portal → Shopify (etapa 2,
// 30-nov-2026). Sin red; pruebas en __tests__/sincronizar.test.ts.
//
// Decisiones del dueño (30-nov):
//   - El PORTAL manda en stock y en precio; Shopify solo refleja.
//   - El stock va a la sucursal Otavalo. Las demás sucursales no se tocan.
//   - Agotado = stock 0 con el anuncio activo; Shopify debe bloquear la
//     compra ("Continuar vendiendo cuando esté agotado" APAGADO).
// Stock del portal = unidades LIBRES de los registros que se pueden vender en
// el mostrador HOY (la misma regla del buscador de factura/recibo: disponible
// para venta, recibido, inspección firmada si la requiere, precio > 0).
// Precio = el del registro que se vende primero (el lote más antiguo).

import { unidadViva } from "@/lib/shipping-v2/publicaciones";
import { unidadesLibres } from "@/lib/shipping-v2/unidades";

export type RegistroPortalShopify = {
  id: string;
  sku: string;
  estado: string;
  categoria: string;
  cantidad: number | null;
  cantidadReservada: number | null;
  reservado: boolean;
  disponibleVenta: boolean;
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

/** ¿Se puede vender HOY en el mostrador? (misma regla que el buscador de factura/recibo) */
export function vendibleEnTienda(r: RegistroPortalShopify): boolean {
  return (
    r.disponibleVenta &&
    r.recibido &&
    (!r.requiereInspeccion || r.inspeccionFirmada) &&
    (r.cantidad ?? 0) >= 1 &&
    (r.precio ?? 0) > 0 &&
    normal(r.categoria) !== LICENCIA
  );
}

function porAntiguedad(a: RegistroPortalShopify, b: RegistroPortalShopify) {
  return String(a.fechaRegistro ?? "").localeCompare(String(b.fechaRegistro ?? "")) || a.id.localeCompare(b.id);
}

/** Stock y precio del SKU en el portal. */
export function resumenPortal(registros: RegistroPortalShopify[]): { stock: number; precio: number | null; preciosDistintos: boolean } {
  const vendibles = registros.filter(vendibleEnTienda).sort(porAntiguedad);
  const conStock = vendibles.filter((r) => unidadesLibres({ cantidad: r.cantidad, cantidadReservada: r.cantidadReservada, reservado: r.reservado }) > 0);
  const stock = conStock.reduce((s, r) => s + unidadesLibres({ cantidad: r.cantidad, cantidadReservada: r.cantidadReservada, reservado: r.reservado }), 0);
  // Precio: el que se vende primero (lote más antiguo con unidades libres); agotado → el del registro vivo más reciente.
  let precio = conStock[0]?.precio ?? null;
  if (precio === null) {
    const vivos = registros.filter((r) => unidadViva({ estado: r.estado }) && (r.precio ?? 0) > 0).sort(porAntiguedad);
    precio = vivos.length ? vivos[vivos.length - 1].precio : null;
  }
  const precios = new Set(conStock.map((r) => r.precio));
  return { stock, precio, preciosDistintos: precios.size > 1 };
}

function dinero(v: number | null) {
  return v === null ? "—" : `$${Number.isInteger(v) ? v : v.toFixed(2)}`;
}

export function planSincronizacion(vinculo: VinculoParaSincronizar, registros: RegistroPortalShopify[]): PlanSincronizacion {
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
  if (resumen.precio === null) plan.avisos.push("Sin precio de venta en el portal: el precio no se toca.");
  else if (variante.precio === null || Math.abs(variante.precio - resumen.precio) > 0.009) plan.precio = { varianteId: variante.id, de: variante.precio, a: resumen.precio };
  if (resumen.preciosDistintos) plan.avisos.push("Los lotes del portal tienen precios distintos: va el del más antiguo.");
  if (variante.vendeSinStock || !variante.controlaStock) plan.bloquearSinStock = { varianteId: variante.id };
  if (!variante.inventarioId) plan.avisos.push("Sin inventario en Shopify: el stock no se toca.");
  else if (variante.enTienda === null || variante.enTienda !== resumen.stock) {
    plan.stock = { inventarioId: variante.inventarioId, de: variante.enTienda, a: resumen.stock, activar: variante.enTienda === null };
  }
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
