/**
 * Shopify: reglas de la sincronización portal → Shopify (precio y stock).
 * Ejecutar: npm test shopify
 */
import { describirCambios, hayCambios, planSincronizacion, resumenPortal, vendibleEnTienda, type RegistroPortalShopify, type VinculoParaSincronizar } from "../sincronizar";

let fallos = 0;
function assert(condicion: unknown, mensaje: string) {
  if (condicion) console.log(`✓ ${mensaje}`);
  else { fallos++; console.error(`✗ ${mensaje}`); }
}

let n = 0;
const reg = (extra: Partial<RegistroPortalShopify> = {}): RegistroPortalShopify => ({
  id: `rec${++n}`, sku: "OTR-000221", estado: "Disponible", categoria: "Otros", cantidad: 1, cantidadReservada: 0, reservado: false,
  disponibleVenta: true, recibido: true, requiereInspeccion: false, inspeccionFirmada: false, precio: 15, fechaRegistro: "2026-10-01", ...extra,
});
const vinculo = (extra: Partial<VinculoParaSincronizar["variantes"][number]> = {}, producto: Partial<VinculoParaSincronizar> = {}): VinculoParaSincronizar => ({
  sku: "OTR-000221", publicacionId: "recPub", productoId: "gid://shopify/Product/1", estadoProducto: "ACTIVE",
  variantes: [{ id: "gid://shopify/ProductVariant/1", inventarioId: "gid://shopify/InventoryItem/1", precio: 25, vendeSinStock: false, controlaStock: true, enTienda: 1, enOtras: 0, ...extra }],
  ...producto,
});

// ─── Qué se puede vender (misma regla del mostrador) ────────────────────────
assert(vendibleEnTienda(reg()), "disponible, recibido y con precio → se vende");
assert(!vendibleEnTienda(reg({ recibido: false })), "en camino → no cuenta para la tienda");
assert(!vendibleEnTienda(reg({ requiereInspeccion: true })), "falta firmar la inspección → no cuenta");
assert(vendibleEnTienda(reg({ requiereInspeccion: true, inspeccionFirmada: true })), "inspección firmada → cuenta");
assert(!vendibleEnTienda(reg({ disponibleVenta: false })), "no disponible para venta → no cuenta");
assert(!vendibleEnTienda(reg({ precio: 0 })), "sin precio → no cuenta");
assert(!vendibleEnTienda(reg({ categoria: "Licencia digital" })), "licencias → no (se venden por su unidad DIG)");

// ─── Stock y precio del portal ───────────────────────────────────────────────
{
  const r = resumenPortal([reg({ cantidad: 5, cantidadReservada: 2, precio: 20, fechaRegistro: "2026-09-01" }), reg({ cantidad: 3, precio: 22, fechaRegistro: "2026-11-01" }), reg({ recibido: false, cantidad: 4 })]);
  assert(r.stock === 6, "stock = unidades libres de lo que se vende hoy (3 + 3; lo reservado y lo en camino no cuentan)");
  assert(r.precio === 20 && r.preciosDistintos, "precio = el del lote más antiguo, con aviso de precios distintos");
  const agotado = resumenPortal([reg({ cantidad: 1, cantidadReservada: 1, precio: 30 }), reg({ estado: "Vendido", cantidad: 0, precio: 99, fechaRegistro: "2026-12-01" })]);
  assert(agotado.stock === 0 && agotado.precio === 30, "agotado → stock 0 y el precio del registro vivo más reciente");
}

// ─── El caso del dueño: OTR-000221 $15 en el portal, $25 en Shopify ─────────
{
  const p = planSincronizacion(vinculo(), [reg()]);
  assert(p.precio?.de === 25 && p.precio.a === 15, "precio $25 → $15");
  assert(!p.stock && !p.bloquearSinStock && hayCambios(p), "stock igual (1) → solo cambia el precio");
  assert(describirCambios(p).join(" · ") === "Precio $25 → $15", "descripción corta del cambio");
}

// ─── Agotado: stock 0, anuncio activo, Shopify debe bloquear la compra ──────
{
  const p = planSincronizacion(vinculo({ precio: 15, enTienda: 1, vendeSinStock: true }), [reg({ cantidad: 1, cantidadReservada: 1 })]);
  assert(p.stock?.a === 0 && p.stock.de === 1, "se vendió/reservó en el portal → stock 0 en Shopify");
  assert(Boolean(p.bloquearSinStock), "si estaba encendido «Continuar vendiendo cuando esté agotado», se apaga");
  assert(!p.precio, "el precio no cambia si es el mismo");
}

// ─── Sin activar en la sucursal Otavalo ─────────────────────────────────────
{
  const p = planSincronizacion(vinculo({ precio: 15, enTienda: null }), [reg({ cantidad: 2 })]);
  assert(p.stock?.activar === true && p.stock.a === 2, "si no está activado en Otavalo, se activa con su stock");
}

// ─── Lo que NO se sincroniza ─────────────────────────────────────────────────
{
  const varios = planSincronizacion({ ...vinculo(), variantes: [vinculo().variantes[0], { ...vinculo().variantes[0], id: "v2", inventarioId: "i2" }] }, [reg()]);
  assert(Boolean(varios.omitido?.includes("repartir")) && !hayCambios(varios), "con varias variantes espera a que se reparta por color");
  assert(Boolean(planSincronizacion(vinculo(), [reg({ categoria: "Licencia digital" })]).omitido?.includes("Licencia")), "licencias digitales: aparte");
  assert(Boolean(planSincronizacion(vinculo({}, { estadoProducto: "ARCHIVED" }), [reg()]).omitido?.includes("Archivado")), "archivado en Shopify: no se toca");
  assert(Boolean(planSincronizacion(vinculo(), []).omitido), "SKU que ya no existe en el portal: no se toca");
  const sinPrecio = planSincronizacion(vinculo(), [reg({ precio: null, cantidad: 1 })]);
  assert(!sinPrecio.precio && sinPrecio.avisos.some((a) => a.includes("Sin precio")), "sin precio en el portal: el precio de Shopify no se toca");
  const otras = planSincronizacion(vinculo({ precio: 15, enOtras: 3 }), [reg()]);
  assert(otras.avisos.some((a) => a.includes("otra sucursal")) && !otras.stock, "stock en otra sucursal: se avisa, no se toca");
}

if (fallos) {
  console.error(`\n${fallos} prueba(s) fallaron.`);
  process.exit(1);
}
console.log("\nSincronización Shopify: todo bien.");
