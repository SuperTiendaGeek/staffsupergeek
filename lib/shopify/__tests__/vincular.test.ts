/**
 * Shopify: vincular un SKU con su producto (30-nov-2026), contra Airtable y
 * Shopify simulados en memoria.
 *
 * Caso real (ACC-000208, OTR-000221): un SKU que existe en el portal pero
 * todavía no tenía anuncio de Shopify daba "no existe en el portal", porque
 * sus unidades se buscaban sin el permiso del empleado.
 *
 * Ejecutar: npm test shopify
 */
import { staffShippingV2Access } from "@/lib/shipping-v2/access";
import { SHIPPING_V2_ITEM_FIELDS as F, SHIPPING_V2_TABLES as T } from "@/lib/shipping-v2/schema.generated";
import { vincularShopify } from "../vinculos-servidor";

let fallos = 0;
function assert(condicion: unknown, mensaje: string) {
  if (condicion) console.log(`✓ ${mensaje}`);
  else { fallos++; console.error(`✗ ${mensaje}`); }
}

// ── Airtable simulado ───────────────────────────────────────────────────────
type Registro = { id: string; createdTime: string; fields: Record<string, unknown> };
const tablas = new Map<string, Map<string, Registro>>();
let siguiente = 1;
function crear(tabla: string, fields: Record<string, unknown>, id = `recSIM${String(siguiente++).padStart(11, "0")}`) {
  if (!tablas.has(tabla)) tablas.set(tabla, new Map());
  const r = { id, createdTime: "2026-11-30T10:00:00.000Z", fields };
  tablas.get(tabla)!.set(id, r);
  return r;
}
function json(status: number, cuerpo: unknown) {
  return new Response(JSON.stringify(cuerpo), { status, headers: { "Content-Type": "application/json" } });
}

// ── Shopify simulado ────────────────────────────────────────────────────────
const PRODUCTO = "gid://shopify/Product/9001";
const VARIANTE = "gid://shopify/ProductVariant/7001";
let skuEnShopify = "ELEC-ORE64S3 P2N1";
const mutaciones: string[] = [];

function shopify(cuerpo: { query: string; variables: Record<string, unknown> }) {
  if (cuerpo.query.includes("query Producto")) {
    return json(200, { data: { product: {
      id: PRODUCTO, title: "Teléfono Inalámbrico Oregon Scientific LS328 con Base y Pantalla", handle: "telefono", status: "ACTIVE",
      updatedAt: "2026-11-30T10:00:00Z", totalInventory: 1, onlineStoreUrl: "https://supertiendageek.com/products/telefono", enTiendaOnline: true,
      variants: { nodes: [{ id: VARIANTE, title: "Default Title", sku: skuEnShopify, price: "20.00", inventoryQuantity: 1, inventoryItem: { id: "gid://shopify/InventoryItem/5001", tracked: true } }] },
    } } });
  }
  if (cuerpo.query.includes("query PorSku")) return json(200, { data: { productVariants: { nodes: [] } } });
  if (cuerpo.query.includes("mutation CambiarSku")) {
    const v = (cuerpo.variables.variants as Array<{ id: string; inventoryItem: { sku: string } }>)[0];
    mutaciones.push(v.inventoryItem.sku);
    skuEnShopify = v.inventoryItem.sku;
    return json(200, { data: { productVariantsBulkUpdate: { productVariants: [{ id: v.id, sku: skuEnShopify }], userErrors: [] } } });
  }
  return json(400, { errors: [{ message: "consulta no simulada" }] });
}

global.fetch = (async (entrada: string | URL | Request, init?: RequestInit) => {
  const url = new URL(String(entrada instanceof Request ? entrada.url : entrada));
  const metodo = (init?.method ?? "GET").toUpperCase();
  if (url.hostname.endsWith("myshopify.com")) {
    if (url.pathname.endsWith("/oauth/access_token")) return json(200, { access_token: "token-simulado", expires_in: 86399 });
    return shopify(JSON.parse(String(init?.body ?? "{}")));
  }
  const partes = decodeURIComponent(url.pathname).split("/").filter(Boolean);
  const tabla = partes[2];
  if (!tablas.has(tabla)) tablas.set(tabla, new Map());
  const store = tablas.get(tabla)!;
  if (metodo === "POST" || metodo === "PATCH") {
    const body = JSON.parse(String(init?.body ?? "{}")) as { records: Array<{ id?: string; fields: Record<string, unknown> }> };
    const records = body.records.map((r) => {
      if (r.id) {
        const actual = store.get(r.id)!;
        actual.fields = { ...actual.fields, ...r.fields };
        return actual;
      }
      return crear(tabla, r.fields);
    });
    return json(200, { records });
  }
  let registros = [...store.values()];
  const formula = url.searchParams.get("filterByFormula") ?? "";
  const porSku = formula.match(/LOWER\(\{([^}]+)\}\)\s*=\s*LOWER\('([^']*)'\)/);
  if (porSku) registros = registros.filter((r) => String(r.fields[porSku[1]] ?? "").toLowerCase() === porSku[2].toLowerCase());
  const igual = formula.match(/^\{([^}]+)\}\s*=\s*'([^']*)'$/);
  if (igual) registros = registros.filter((r) => String(r.fields[igual[1]] ?? "") === igual[2]);
  return json(200, { records: registros });
}) as typeof fetch;

process.env.AIRTABLE_API_KEY = "fake-token-para-test";
process.env.AIRTABLE_BASE_ID = "appFAKEBASE0001";
process.env.SHOPIFY_SHOP = "tienda-prueba";
process.env.SHOPIFY_SHOP_DOMAIN = "tienda-prueba.myshopify.com";
process.env.SHOPIFY_CLIENT_ID = "id-simulado";
process.env.SHOPIFY_CLIENT_SECRET = "secreto-simulado";

crear(T.items, { [F.sku]: "ACC-000208", [F.nombre]: "Teléfono Inalámbrico Oregon Scientific LS328 con Base y Pantalla", [F.estadoItem]: "Disponible", [F.cantidad]: 1 });
crear(T.items, { [F.sku]: "ACC-000300", [F.nombre]: "Otro artículo", [F.estadoItem]: "Disponible", [F.cantidad]: 1 });
crear("Shipping Publicaciones", { SKU: "ACC-000300", Canal: "Shopify", Alcance: "Producto", Estado: "Publicado", "ID en el canal": "gid://shopify/Product/1", "ID variante en el canal": "gid://shopify/ProductVariant/1" });

async function main() {
  const access = staffShippingV2Access();

  // 1. El caso real: SKU del portal sin anuncio de Shopify todavía.
  let error = "";
  let resultado: Awaited<ReturnType<typeof vincularShopify>> | null = null;
  try {
    resultado = await vincularShopify({ sku: "ACC-000208", productoId: PRODUCTO, varianteId: VARIANTE }, { actor: "Maritza Moreno", access });
  } catch (e) {
    error = e instanceof Error ? e.message : String(e);
  }
  assert(!error, `un SKU que existe en el portal se vincula aunque no tenga anuncio de Shopify (${error || "ok"})`);
  assert(mutaciones.join(",") === "ACC-000208", "en Shopify queda el SKU del portal");
  assert(resultado?.skuCorregido === true && resultado.skuShopify === "ACC-000208", "la respuesta dice que el SKU se corrigió");
  const anuncio = [...(tablas.get("Shipping Publicaciones")?.values() ?? [])].find((r) => r.fields.SKU === "ACC-000208");
  assert(anuncio?.fields["ID en el canal"] === PRODUCTO && anuncio.fields["ID variante en el canal"] === VARIANTE, "se crea el anuncio de Shopify con el vínculo");
  assert(anuncio?.fields["SKU en el canal antes"] === "ELEC-ORE64S3 P2N1", "queda guardado el SKU que tenía Shopify");
  assert(anuncio?.fields.Estado === "Publicado" && anuncio.fields["Estado en el canal"] === "Activo", "estado según lo que se ve hoy en Shopify");
  assert(!anuncio?.fields["Publicado por"] && anuncio?.fields["Vinculado por"] === "Maritza Moreno", "no inventa quién publicó; sí quién vinculó");

  // 2. Un SKU ya vinculado a otro producto: error y NADA cambia en Shopify.
  const antes = mutaciones.length;
  let error2 = "";
  try {
    await vincularShopify({ sku: "ACC-000300", productoId: PRODUCTO, varianteId: VARIANTE }, { actor: "Maritza Moreno", access });
  } catch (e) {
    error2 = e instanceof Error ? e.message : String(e);
  }
  assert(error2.includes("ya está vinculado"), "un SKU vinculado a otro producto no se vuelve a vincular");
  assert(mutaciones.length === antes, "…y no se toca Shopify");

  // 3. Un SKU que de verdad no existe en el portal (p. ej. mal escrito en "Otro SKU…").
  const antes3 = mutaciones.length;
  let error3 = "";
  try {
    await vincularShopify({ sku: "ACC-999999", productoId: PRODUCTO, varianteId: VARIANTE }, { actor: "Maritza Moreno", access });
  } catch (e) {
    error3 = e instanceof Error ? e.message : String(e);
  }
  assert(error3.includes("no existe en el portal"), `un SKU inexistente da error (${error3})`);
  assert(mutaciones.length === antes3, "…antes de tocar Shopify");

  if (fallos) {
    console.error(`\n${fallos} prueba(s) fallaron.`);
    process.exit(1);
  }
  console.log("\nVincular con Shopify: todo bien.");
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
