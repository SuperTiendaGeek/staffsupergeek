/**
 * Shopify: reglas puras (IDs, enlace al admin, indicador, token, límite).
 * Ejecutar: npm test shopify
 */
import { esperaPorLimite, estadoEnElCanal, gidProducto, idNumerico, indicadorShopify, mismoSku, normalizarSku, textoErrores, tokenVigente, urlAdminProducto, venceEn } from "../reglas";

let fallos = 0;
function assert(condicion: unknown, mensaje: string) {
  if (condicion) console.log(`✓ ${mensaje}`);
  else { fallos++; console.error(`✗ ${mensaje}`); }
}

assert(idNumerico("gid://shopify/Product/8123456789") === "8123456789", "gid → número");
assert(idNumerico("8123456789") === "8123456789", "número suelto → el mismo");
assert(idNumerico("") === "" && idNumerico(null) === "", "vacío → vacío");
assert(gidProducto("8123") === "gid://shopify/Product/8123", "número → gid de producto");
assert(
  urlAdminProducto("f35bf0-3d", "gid://shopify/Product/8123") === "https://admin.shopify.com/store/f35bf0-3d/products/8123",
  "enlace para editar en el admin de Shopify"
);
assert(urlAdminProducto("f35bf0-3d.myshopify.com", "8123") === "https://admin.shopify.com/store/f35bf0-3d/products/8123", "acepta también el dominio completo");
assert(urlAdminProducto("", "8123") === "" && urlAdminProducto("f35bf0-3d", "") === "", "sin tienda o sin producto → sin enlace");

assert(normalizarSku(" lap-000120 ") === "LAP-000120", "SKU normalizado");
assert(mismoSku("lap-000120", "LAP-000120") && !mismoSku("", ""), "dos SKU vacíos no son el mismo");

assert(indicadorShopify({ status: "ACTIVE", enTiendaOnline: true }).clave === "en_tienda", "activo + tienda online → En la web");
assert(indicadorShopify({ status: "ACTIVE", enTiendaOnline: false }).clave === "oculto", "activo sin tienda online → Oculto en la web");
assert(indicadorShopify({ status: "UNLISTED", enTiendaOnline: true }).clave === "no_listado", "no listado");
assert(indicadorShopify({ status: "DRAFT", enTiendaOnline: false }).clave === "borrador", "borrador");
assert(indicadorShopify({ status: "ARCHIVED", enTiendaOnline: false }).clave === "archivado", "archivado");
assert(indicadorShopify(null).clave === "eliminado", "sin producto → no existe");
assert(indicadorShopify({ status: "ACTIVE", enTiendaOnline: true }, { error: true }).clave === "sin_conexion", "error de lectura → sin conexión");
assert(estadoEnElCanal({ status: "ACTIVE", enTiendaOnline: true }) === "Activo", "Estado en el canal: Activo");
assert(estadoEnElCanal({ status: "DRAFT", enTiendaOnline: false }) === "Pausado", "Estado en el canal: Pausado");
assert(estadoEnElCanal({ status: "ARCHIVED", enTiendaOnline: false }) === "Cerrado", "Estado en el canal: Cerrado");

const ahora = 1_000_000_000;
assert(tokenVigente({ expiraEn: ahora + 10 * 60_000 }, ahora), "token con 10 min → vigente");
assert(!tokenVigente({ expiraEn: ahora + 4 * 60_000 }, ahora), "token con 4 min → se renueva");
assert(!tokenVigente(null, ahora), "sin token → se pide");
assert(venceEn(86399, ahora) === ahora + 86399_000, "expires_in en segundos");
assert(venceEn(undefined, ahora) === ahora + 23 * 3600_000, "sin expires_in → 23 h");

assert(esperaPorLimite(500, { maximumAvailable: 2000, currentlyAvailable: 100, restoreRate: 100 }) === 4100, "espera lo que falta para el costo pedido");
assert(esperaPorLimite(0, null, 3) === 4000, "sin datos de límite → espera creciente");
assert(esperaPorLimite(10_000, { maximumAvailable: 2000, currentlyAvailable: 0, restoreRate: 10 }) === 10_000, "la espera tiene tope");

assert(textoErrores([{ field: ["variants", "0", "sku"], message: "is invalid" }]) === "variants.0.sku: is invalid", "userErrors legibles");

if (fallos) {
  console.error(`\n${fallos} prueba(s) fallaron.`);
  process.exit(1);
}
console.log("\nReglas Shopify: todo bien.");
