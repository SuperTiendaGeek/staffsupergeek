/**
 * Shopify: reglas de la sincronización portal → Shopify (precio y stock).
 * Ejecutar: npm test shopify
 */
import { cuentaParaShopify, describirCambios, hayCambios, kardexNoCuadra, planSincronizacion, resumenPortal, type RegistroPortalShopify, type VinculoParaSincronizar } from "../sincronizar";

let fallos = 0;
function assert(condicion: unknown, mensaje: string) {
  if (condicion) console.log(`✓ ${mensaje}`);
  else { fallos++; console.error(`✗ ${mensaje}`); }
}

let n = 0;
const reg = (extra: Partial<RegistroPortalShopify> = {}): RegistroPortalShopify => ({
  id: `rec${++n}`, sku: "OTR-000221", estado: "Disponible", estadoRevision: "Recibido correctamente", categoria: "Otros", usoLocal: false,
  cantidad: 1, cantidadReservada: 0, reservado: false, recibido: true, requiereInspeccion: false, inspeccionFirmada: false,
  precio: 15, fechaRegistro: "2026-10-01", ...extra,
});
const vinculo = (extra: Partial<VinculoParaSincronizar["variantes"][number]> = {}, producto: Partial<VinculoParaSincronizar> = {}): VinculoParaSincronizar => ({
  sku: "OTR-000221", publicacionId: "recPub", productoId: "gid://shopify/Product/1", estadoProducto: "ACTIVE",
  variantes: [{ id: "gid://shopify/ProductVariant/1", inventarioId: "gid://shopify/InventoryItem/1", precio: 25, vendeSinStock: false, controlaStock: true, enTienda: 1, comprometidas: 0, enOtras: 0, ...extra }],
  ...producto,
});

// ─── Caso real 4-dic: ACC-000034 "En revisión", requiere inspección, sin firma ─
{
  const acc34 = reg({ sku: "ACC-000034", estado: "En revisión", estadoRevision: "Recibido pendiente de revisión", requiereInspeccion: true, inspeccionFirmada: false });
  assert(cuentaParaShopify(acc34), "ACC-000034: una inspección pendiente NO lo esconde de Shopify (es una vitrina)");
  const p = planSincronizacion(vinculo({ precio: 15, enTienda: 1 }, { sku: "ACC-000034" }), [acc34]);
  assert(p.portal.stock === 1 && !p.stock, "…su stock es 1, igual que en Shopify: no se baja a 0");
  assert(p.avisos.some((a) => a.includes("sin inspección firmada")), "…con un aviso: se revisa antes de entregar");
}

// ─── Qué cuenta y qué no ─────────────────────────────────────────────────────
assert(cuentaParaShopify(reg({ precio: null })), "sin precio en el portal: igual cuenta para el stock");
assert(cuentaParaShopify(reg({ estado: "Reservado", cantidad: 3, cantidadReservada: 1 })), "parcialmente reservado: cuenta (se restan las apartadas)");
assert(!cuentaParaShopify(reg({ recibido: false, estado: "En tránsito" })), "en camino: no está en la tienda (irá a \"Reservar\")");
assert(!cuentaParaShopify(reg({ estado: "Pieza en espera" })), "pieza de un despiece sin completar: no");
assert(!cuentaParaShopify(reg({ usoLocal: true })), "activo de la tienda (uso local): no");
assert(!cuentaParaShopify(reg({ estado: "Con novedad" })), "con una novedad abierta: no");
assert(!cuentaParaShopify(reg({ estado: "Perdido en tienda" })), "perdido en tienda: no");
assert(!cuentaParaShopify(reg({ estadoRevision: "Dañado" })), "la revisión lo encontró dañado: no");
assert(!cuentaParaShopify(reg({ estado: "Vendido", cantidad: 0 })), "vendido: no");
assert(!cuentaParaShopify(reg({ categoria: "Licencia digital" })), "licencias: aparte (por su unidad DIG)");

// ─── Stock y precio ──────────────────────────────────────────────────────────
{
  const r = resumenPortal([
    reg({ cantidad: 5, cantidadReservada: 2, precio: 20, fechaRegistro: "2026-09-01" }),
    reg({ cantidad: 3, precio: 22, fechaRegistro: "2026-11-01", estado: "En revisión", requiereInspeccion: true }),
    reg({ recibido: false, estado: "En tránsito", cantidad: 4 }),
  ]);
  assert(r.stock === 6, "stock = libres en la tienda (3 + 3); lo apartado y lo en camino no cuentan");
  assert(r.precio === 20 && r.preciosDistintos, "precio = el del lote más antiguo, con aviso de precios distintos");
  assert(r.sinInspeccion === 3, "cuenta cuántas se publican sin inspección firmada");
  const sinPrecio = resumenPortal([reg({ precio: null, fechaRegistro: "2026-09-01" }), reg({ precio: 18, fechaRegistro: "2026-10-01" })]);
  assert(sinPrecio.stock === 2 && sinPrecio.precio === 18, "un lote sin precio aporta stock; el precio sale del siguiente que sí tiene");
  const agotado = resumenPortal([reg({ cantidad: 1, cantidadReservada: 1, precio: 30 }), reg({ estado: "Vendido", cantidad: 0, precio: 99, fechaRegistro: "2026-12-01" })]);
  assert(agotado.stock === 0 && agotado.precio === 30, "agotado → stock 0 y el precio del registro vivo más reciente");
}

// ─── OTR-000221: $15 en el portal, $25 en Shopify ───────────────────────────
{
  const p = planSincronizacion(vinculo(), [reg()]);
  assert(p.precio?.de === 25 && p.precio.a === 15 && !p.stock && hayCambios(p), "solo cambia el precio $25 → $15");
  assert(describirCambios(p).join(" · ") === "Precio $25 → $15", "descripción corta del cambio");
  const sinPrecio = planSincronizacion(vinculo({ enTienda: 0 }), [reg({ precio: null })]);
  assert(!sinPrecio.precio && sinPrecio.stock?.a === 1 && sinPrecio.avisos.some((a) => a.includes("Sin precio")), "sin precio en el portal: sube el stock y el precio de Shopify no se toca");
}

// ─── Agotado ─────────────────────────────────────────────────────────────────
{
  const p = planSincronizacion(vinculo({ precio: 15, enTienda: 1, vendeSinStock: true }), [reg({ cantidad: 1, cantidadReservada: 1 })]);
  assert(p.stock?.a === 0 && p.stock.de === 1, "apartado en el portal → stock 0 en Shopify");
  assert(Boolean(p.bloquearSinStock), "y se apaga «Continuar vendiendo cuando esté agotado»");
}

// ─── Guardas ─────────────────────────────────────────────────────────────────
{
  const r = reg({ id: "recK", cantidad: 2 });
  assert(kardexNoCuadra([r], new Map([["recK", 2]])).length === 0, "Kardex 2 = registro 2: cuadra");
  const p = planSincronizacion(vinculo({ precio: 15, enTienda: 1 }), [r], new Map([["recK", 1]]));
  assert(!p.stock && p.avisos.some((a) => a.includes("Kardex no cuadra")), "Kardex 1 ≠ registro 2: el stock NO se cambia y se avisa");
  const sinMovimientos = planSincronizacion(vinculo({ precio: 15, enTienda: 1 }), [reg({ id: "recNuevo" })], new Map());
  assert(!sinMovimientos.stock && sinMovimientos.avisos.some((a) => a.includes("Kardex")), "registro sin movimientos en el Kardex: no se inventa stock");

  const web = planSincronizacion(vinculo({ precio: 15, enTienda: 0, comprometidas: 1 }), [reg()]);
  assert(!web.stock && web.avisos.some((a) => a.includes("pedido(s) web")), "pedido web sin registrar en el portal: el stock NO se sube (no se vende dos veces)");
  const baja = planSincronizacion(vinculo({ precio: 15, enTienda: 2, comprometidas: 1 }), [reg()]);
  assert(baja.stock?.a === 1, "bajar el stock sí se permite aunque haya pedidos web");
  const activar = planSincronizacion(vinculo({ precio: 15, enTienda: null }), [reg({ cantidad: 2 })]);
  assert(activar.stock?.activar === true && activar.stock.a === 2, "no activado en Otavalo: se activa con su stock");
}

// ─── Lo que NO se sincroniza ─────────────────────────────────────────────────
{
  const varios = planSincronizacion({ ...vinculo(), variantes: [vinculo().variantes[0], { ...vinculo().variantes[0], id: "v2", inventarioId: "i2" }] }, [reg()]);
  assert(Boolean(varios.omitido?.includes("repartir")) && !hayCambios(varios), "con varias variantes espera a repartir por color");
  assert(Boolean(planSincronizacion(vinculo(), [reg({ categoria: "Licencia digital" })]).omitido?.includes("Licencia")), "licencias digitales: aparte");
  assert(Boolean(planSincronizacion(vinculo({}, { estadoProducto: "ARCHIVED" }), [reg()]).omitido?.includes("Archivado")), "archivado en Shopify: no se toca");
  assert(Boolean(planSincronizacion(vinculo(), []).omitido), "SKU que ya no existe en el portal: no se toca");
  const otras = planSincronizacion(vinculo({ precio: 15, enOtras: 3 }), [reg()]);
  assert(otras.avisos.some((a) => a.includes("otra sucursal")) && !otras.stock, "stock en otra sucursal: se avisa, no se toca");
}

if (fallos) {
  console.error(`\n${fallos} prueba(s) fallaron.`);
  process.exit(1);
}
console.log("\nSincronización Shopify: todo bien.");
