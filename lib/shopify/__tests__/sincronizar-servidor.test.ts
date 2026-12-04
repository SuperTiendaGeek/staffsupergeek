/**
 * Shopify etapa 2: sincronizar precio y stock de un SKU, contra Airtable y
 * Shopify simulados. Caso real del dueño (30-nov): OTR-000221 vinculado, $15
 * en el portal y $25 en Shopify.
 * Ejecutar: npm test shopify
 */
import { SHIPPING_V2_ITEM_FIELDS as F, SHIPPING_V2_TABLES as T } from "@/lib/shipping-v2/schema.generated";
import { archivarEnShopify, sincronizarSkusShopify } from "../sincronizacion-servidor";

let fallos = 0;
function assert(condicion: unknown, mensaje: string) {
  if (condicion) console.log(`✓ ${mensaje}`);
  else { fallos++; console.error(`✗ ${mensaje}`); }
}

type Registro = { id: string; createdTime: string; fields: Record<string, unknown> };
const tablas = new Map<string, Map<string, Registro>>();
let siguiente = 1;
function crear(tabla: string, fields: Record<string, unknown>) {
  if (!tablas.has(tabla)) tablas.set(tabla, new Map());
  const r = { id: `recSIM${String(siguiente++).padStart(11, "0")}`, createdTime: "2026-11-30T10:00:00.000Z", fields };
  tablas.get(tabla)!.set(r.id, r);
  return r;
}
const json = (status: number, cuerpo: unknown) => new Response(JSON.stringify(cuerpo), { status, headers: { "Content-Type": "application/json" } });

// ── Shopify simulado ────────────────────────────────────────────────────────
const OTAVALO = "gid://shopify/Location/77488357625";
type Prod = { id: string; titulo: string; estado: string; variantes: Array<{ id: string; inv: string; precio: number; politica: "DENY" | "CONTINUE"; disponible: number }> };
const productos = new Map<string, Prod>([
  ["gid://shopify/Product/221", { id: "gid://shopify/Product/221", titulo: "Sistema de Alivio de Dolor AccuRelief", estado: "ACTIVE", variantes: [{ id: "gid://shopify/ProductVariant/221", inv: "gid://shopify/InventoryItem/221", precio: 25, politica: "DENY", disponible: 1 }] }],
  ["gid://shopify/Product/300", { id: "gid://shopify/Product/300", titulo: "Cable", estado: "ACTIVE", variantes: [{ id: "gid://shopify/ProductVariant/300", inv: "gid://shopify/InventoryItem/300", precio: 5, politica: "CONTINUE", disponible: 2 }] }],
  ["gid://shopify/Product/900", { id: "gid://shopify/Product/900", titulo: "Viejo", estado: "ACTIVE", variantes: [{ id: "gid://shopify/ProductVariant/900", inv: "gid://shopify/InventoryItem/900", precio: 9, politica: "DENY", disponible: 0 }] }],
  ["gid://shopify/Product/34", { id: "gid://shopify/Product/34", titulo: "Cargador Apple 18W", estado: "ACTIVE", variantes: [{ id: "gid://shopify/ProductVariant/34", inv: "gid://shopify/InventoryItem/34", precio: 15, politica: "DENY", disponible: 0 }] }],
  ["gid://shopify/Product/50", { id: "gid://shopify/Product/50", titulo: "Mouse", estado: "ACTIVE", variantes: [{ id: "gid://shopify/ProductVariant/50", inv: "gid://shopify/InventoryItem/50", precio: 10, politica: "DENY", disponible: 1 }] }],
]);
const llamadas: Array<{ op: string; variables: Record<string, unknown> }> = [];
let ventaEnLaWeb = false; // simula una venta en Shopify entre la lectura y la escritura
let kardexCaido = false;
const comprometidas = new Map<string, number>(); // pedidos web sin despachar (aún no registrados en el portal)

function shopify(cuerpo: { query: string; variables: Record<string, unknown> }) {
  const op = /(query|mutation)\s+(\w+)/.exec(cuerpo.query)?.[2] ?? "";
  llamadas.push({ op, variables: cuerpo.variables });
  if (op === "Producto") {
    const p = productos.get(String(cuerpo.variables.id));
    return json(200, { data: { product: p ? {
      id: p.id, title: p.titulo, handle: "x", status: p.estado, updatedAt: "2026-11-30T10:00:00Z", totalInventory: 1, onlineStoreUrl: null, enTiendaOnline: true,
      variants: { nodes: p.variantes.map((v) => ({ id: v.id, title: "Default Title", sku: "X", price: v.precio.toFixed(2), inventoryQuantity: v.disponible, inventoryPolicy: v.politica, inventoryItem: { id: v.inv, tracked: true } })) },
    } : null } });
  }
  if (op === "Inventarios") {
    const ids = cuerpo.variables.ids as string[];
    const todas = [...productos.values()].flatMap((p) => p.variantes);
    return json(200, { data: { nodes: ids.map((id) => {
      const v = todas.find((x) => x.inv === id);
      return v ? { id, inventoryLevels: { nodes: [{ location: { id: OTAVALO }, quantities: [{ name: "available", quantity: v.disponible }, { name: "committed", quantity: comprometidas.get(id) ?? 0 }] }] } } : null;
    }) } });
  }
  if (op === "ActualizarVariantes") {
    for (const c of cuerpo.variables.variants as Array<{ id: string; price?: string; inventoryPolicy?: string }>) {
      const v = [...productos.values()].flatMap((p) => p.variantes).find((x) => x.id === c.id)!;
      if (c.price) v.precio = Number(c.price);
      if (c.inventoryPolicy) v.politica = c.inventoryPolicy as "DENY";
    }
    return json(200, { data: { productVariantsBulkUpdate: { userErrors: [] } } });
  }
  if (op === "FijarStock") {
    const q = (cuerpo.variables.input as { quantities: Array<{ inventoryItemId: string; quantity: number; changeFromQuantity: number }> }).quantities[0];
    const v = [...productos.values()].flatMap((p) => p.variantes).find((x) => x.inv === q.inventoryItemId)!;
    if (ventaEnLaWeb) { v.disponible -= 1; ventaEnLaWeb = false; }
    if (v.disponible !== q.changeFromQuantity) return json(200, { data: { inventorySetQuantities: { userErrors: [{ code: "CHANGE_FROM_QUANTITY_STALE", field: ["input"], message: "stale" }] } } });
    v.disponible = q.quantity;
    return json(200, { data: { inventorySetQuantities: { userErrors: [] } } });
  }
  if (op === "Archivar") {
    const p = productos.get(String((cuerpo.variables.product as { id: string }).id))!;
    p.estado = "ARCHIVED";
    return json(200, { data: { productUpdate: { product: { id: p.id, status: "ARCHIVED" }, userErrors: [] } } });
  }
  return json(400, { errors: [{ message: `no simulado: ${op}` }] });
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
  if (tabla === "Shipping Kardex" && kardexCaido) return json(503, { error: "SERVICE_UNAVAILABLE" });
  if (!tablas.has(tabla)) tablas.set(tabla, new Map());
  const store = tablas.get(tabla)!;
  if (metodo === "POST" || metodo === "PATCH") {
    const body = JSON.parse(String(init?.body ?? "{}")) as { records: Array<{ id?: string; fields: Record<string, unknown> }> };
    return json(200, { records: body.records.map((r) => {
      if (r.id) { const a = store.get(r.id)!; a.fields = { ...a.fields, ...r.fields }; return a; }
      return crear(tabla, r.fields);
    }) });
  }
  let registros = [...store.values()];
  const formula = url.searchParams.get("filterByFormula") ?? "";
  const igual = formula.match(/^\{([^}]+)\}\s*=\s*'([^']*)'$/);
  if (igual) registros = registros.filter((r) => String(r.fields[igual[1]] ?? "") === igual[2]);
  const upper = [...formula.matchAll(/UPPER\(\{([^}]+)\}\) = '([^']*)'/g)];
  if (upper.length) registros = registros.filter((r) => upper.some((m) => String(r.fields[m[1]] ?? "").toUpperCase() === m[2]));
  else if (formula.startsWith("OR(")) {
    const iguales = [...formula.matchAll(/\{([^}]+)\}='([^']*)'/g)];
    registros = registros.filter((r) => iguales.some((m) => String(r.fields[m[1]] ?? "") === m[2]));
  }
  return json(200, { records: registros });
}) as typeof fetch;

process.env.AIRTABLE_API_KEY = "fake-token-para-test";
process.env.AIRTABLE_BASE_ID = "appFAKEBASE0001";
process.env.SHOPIFY_SHOP = "tienda-prueba";
process.env.SHOPIFY_SHOP_DOMAIN = "tienda-prueba.myshopify.com";
process.env.SHOPIFY_CLIENT_ID = "id-simulado";
process.env.SHOPIFY_CLIENT_SECRET = "secreto-simulado";

const vendible = { [F.estadoItem]: "Disponible", [F.categoria]: "Otros", [F.disponibleVenta]: true, [F.recibido]: true, [F.fechaRegistro]: "2026-10-01" };
const KARDEX = "Shipping Kardex";
let clave = 1;
function entrada(registroId: string, sku: string, cantidad: number) {
  crear(KARDEX, { Clave: `k${clave++}`, Fecha: "2026-11-01T10:00:00.000Z", Tipo: "Entrada", Motivo: "Compra recibida", Cantidad: cantidad, "Registro ID": registroId, SKU: sku, "Ámbito": "Mercadería" });
}
const it221 = crear(T.items, { ...vendible, [F.sku]: "OTR-000221", [F.cantidad]: 1, [F.precioVentaFinal]: 15 });
const it300 = crear(T.items, { ...vendible, [F.sku]: "CAB-000300", [F.cantidad]: 2, [F.cantidadReservada]: 2, [F.precioVentaFinal]: 5 });
// ACC-000034 (caso del 4-dic): en la tienda, "En revisión", requiere inspección y sin firmar.
const it34 = crear(T.items, { ...vendible, [F.sku]: "ACC-000034", [F.estadoItem]: "En revisión", [F.disponibleVenta]: false, [F.requiereInspeccion]: true, [F.cantidad]: 1, [F.precioVentaFinal]: 15 });
// Un mouse cuyo Kardex dice 1 pero el registro dice 3.
const it50 = crear(T.items, { ...vendible, [F.sku]: "ACC-000050", [F.cantidad]: 3, [F.precioVentaFinal]: 10 });
entrada(it221.id, "OTR-000221", 1);
entrada(it300.id, "CAB-000300", 2);
entrada(it34.id, "ACC-000034", 1);
entrada(it50.id, "ACC-000050", 1);
entrada("recBORRADO0000001", "ACC-000034", 1); // movimiento de un registro que ya no existe: no suma
const PUBS = "Shipping Publicaciones";
const pub221 = crear(PUBS, { SKU: "OTR-000221", Canal: "Shopify", Alcance: "Producto", Estado: "Publicado", "ID en el canal": "gid://shopify/Product/221", "ID variante en el canal": "gid://shopify/ProductVariant/221" });
crear(PUBS, { SKU: "CAB-000300", Canal: "Shopify", Alcance: "Producto", Estado: "Publicado", "ID en el canal": "gid://shopify/Product/300", "ID variante en el canal": "gid://shopify/ProductVariant/300" });
crear(PUBS, { SKU: "ACC-000034", Canal: "Shopify", Alcance: "Producto", Estado: "Publicado", "ID en el canal": "gid://shopify/Product/34", "ID variante en el canal": "gid://shopify/ProductVariant/34" });
crear(PUBS, { SKU: "ACC-000050", Canal: "Shopify", Alcance: "Producto", Estado: "Publicado", "ID en el canal": "gid://shopify/Product/50", "ID variante en el canal": "gid://shopify/ProductVariant/50" });

async function main() {
  // 1. OTR-000221: solo cambia el precio.
  const [r1] = await sincronizarSkusShopify(["OTR-000221"], { por: "Prueba", origen: "ficha" });
  assert(r1.ok && r1.cambios.join(" · ") === "Precio $25 → $15", `OTR-000221: precio $25 → $15 (${r1.cambios.join(" · ") || r1.error || r1.omitido})`);
  assert(productos.get("gid://shopify/Product/221")!.variantes[0].precio === 15, "en Shopify quedó $15");
  assert(!llamadas.some((l) => l.op === "FijarStock"), "el stock (1 = 1) no se toca");
  assert(pub221.fields["Precio publicado"] === 15 && pub221.fields["Estado en el canal"] === "Activo", "el anuncio anota el precio publicado y el estado en Shopify");

  // 2. Todo reservado en el portal → stock 0 y se apaga "vender sin stock". Pero justo hay una venta en la web.
  ventaEnLaWeb = true;
  const [r2] = await sincronizarSkusShopify(["CAB-000300"], { por: "Prueba", origen: "ficha" });
  const fijar = llamadas.filter((l) => l.op === "FijarStock").at(-1)!;
  const q = (fijar.variables.input as { quantities: Array<{ quantity: number; changeFromQuantity: number }> }).quantities[0];
  assert(q.quantity === 0 && q.changeFromQuantity === 2, "pide poner 0 SOLO si Shopify todavía tiene 2");
  assert(typeof fijar.variables.clave === "string" && String(fijar.variables.clave).length > 10, "lleva clave de idempotencia");
  assert(r2.ok && r2.avisos.some((a) => a.includes("cambió en Shopify")) && !r2.cambios.some((c) => c.startsWith("Stock")), "una venta en la web en el medio NO se pisa: se avisa y se recalcula después");
  assert(productos.get("gid://shopify/Product/300")!.variantes[0].politica === "DENY", "se apagó «Continuar vendiendo cuando esté agotado»");

  // 3. La siguiente pasada sí deja 0.
  const [r3] = await sincronizarSkusShopify(["CAB-000300"], { por: "Prueba", origen: "ficha" });
  assert(r3.cambios.includes("Stock 1 → 0") && productos.get("gid://shopify/Product/300")!.variantes[0].disponible === 0, "la siguiente pasada deja stock 0 (AGOTADO)");

  // 4. Un SKU sin vínculo no se toca.
  const [r4] = await sincronizarSkusShopify(["LAP-999999"], { por: "Prueba", origen: "ficha" });
  assert(Boolean(r4.omitido?.includes("No está vinculado")), "SKU sin vínculo: no se toca");

  // 4b. ACC-000034: la inspección pendiente no lo esconde, pero un pedido web sin registrar frena la subida.
  comprometidas.set("gid://shopify/InventoryItem/34", 1);
  const [r34a] = await sincronizarSkusShopify(["ACC-000034"], { por: "Prueba", origen: "ficha" });
  assert(r34a.ok && !r34a.cambios.length && r34a.avisos.some((a) => a.includes("pedido(s) web")), "con un pedido web sin registrar en el portal, el stock no se sube (no se vende dos veces)");
  comprometidas.delete("gid://shopify/InventoryItem/34");
  const [r34] = await sincronizarSkusShopify(["ACC-000034"], { por: "Prueba", origen: "ficha" });
  assert(r34.cambios.includes("Stock 0 → 1") && productos.get("gid://shopify/Product/34")!.variantes[0].disponible === 1, "ACC-000034 «En revisión» sin firma: se publica con stock 1");
  assert(r34.avisos.some((a) => a.includes("sin inspección firmada")), "…avisando que se revisa antes de entregar");

  // 4c. Kardex 1 ≠ registro 3: el stock no se toca.
  const [r50] = await sincronizarSkusShopify(["ACC-000050"], { por: "Prueba", origen: "ficha" });
  assert(!r50.cambios.length && r50.avisos.some((a) => a.includes("Kardex no cuadra")) && productos.get("gid://shopify/Product/50")!.variantes[0].disponible === 1, "si el Kardex no cuadra, el stock de Shopify no se cambia");

  // 4d. Si el Kardex no se puede leer, falla: nunca se toma como stock 0.
  kardexCaido = true;
  const [r221caido] = await sincronizarSkusShopify(["OTR-000221"], { por: "Prueba", origen: "ficha" }).catch((e) => [{ sku: "OTR-000221", ok: false, cambios: [], error: String(e), avisos: [] }]);
  kardexCaido = false;
  assert(!r221caido.ok && !llamadas.slice(-3).some((l) => l.op === "FijarStock"), "Kardex sin respuesta → error y sin tocar Shopify");

  // 5. Archivar: solo lo que NO está vinculado.
  let error5 = "";
  try { await archivarEnShopify("gid://shopify/Product/221"); } catch (e) { error5 = e instanceof Error ? e.message : String(e); }
  assert(error5.includes("vinculado con OTR-000221") && productos.get("gid://shopify/Product/221")!.estado === "ACTIVE", "un producto vinculado no se archiva desde aquí");
  await archivarEnShopify("gid://shopify/Product/900");
  assert(productos.get("gid://shopify/Product/900")!.estado === "ARCHIVED", "uno que no está en el portal sí se archiva");

  if (fallos) {
    console.error(`\n${fallos} prueba(s) fallaron.`);
    process.exit(1);
  }
  console.log("\nSincronizar (servidor): todo bien.");
}

main().catch((e) => { console.error(e); process.exit(1); });
