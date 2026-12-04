import "server-only";

// Shopify — lectura del catálogo y las pocas escrituras de esta etapa.
// Todo pasa por shopifyGraphQL (cliente.ts).
//
// Lectura completa: por VARIANTES (productVariants, 200 por página): una
// tienda de ~1.000 productos se lee en ~5 consultas en vez de ~40. Se guarda
// 2 minutos en memoria para que la pantalla de vínculos no relea todo tras
// cada confirmación.

import { randomUUID } from "node:crypto";
import { configShopify } from "./config";
import { ErrorShopify, shopifyGraphQL } from "./cliente";
import { normalizarSku, textoErrores, type EstadoProductoShopify } from "./reglas";

export type VarianteShopify = {
  id: string;
  productoId: string;
  inventarioId: string;
  /** "" cuando es la variante única ("Default Title"). */
  titulo: string;
  sku: string;
  precio: number | null;
  stock: number | null;
  controlaStock: boolean;
  /** "Continuar vendiendo cuando esté agotado" encendido: Shopify NO bloquea la venta con stock 0. */
  vendeSinStock: boolean;
};

export type ProductoShopify = {
  id: string;
  titulo: string;
  handle: string;
  estado: EstadoProductoShopify;
  enTiendaOnline: boolean;
  urlPublica: string;
  stockTotal: number | null;
  actualizadoEn: string;
  variantes: VarianteShopify[];
};

type NodoVariante = {
  id: string;
  title: string | null;
  sku: string | null;
  price: string | null;
  inventoryQuantity: number | null;
  inventoryPolicy: "DENY" | "CONTINUE" | null;
  inventoryItem: { id: string; tracked: boolean | null } | null;
};

type NodoProducto = {
  id: string;
  title: string;
  handle: string;
  status: EstadoProductoShopify;
  updatedAt: string;
  totalInventory: number | null;
  onlineStoreUrl: string | null;
  enTiendaOnline: boolean | null;
};

const CAMPOS_PRODUCTO = `id title handle status updatedAt totalInventory onlineStoreUrl enTiendaOnline: publishedOnPublication(publicationId: $tiendaOnline)`;
const CAMPOS_VARIANTE = `id title sku price inventoryQuantity inventoryPolicy inventoryItem { id tracked }`;

function aVariante(v: NodoVariante, productoId: string): VarianteShopify {
  const titulo = String(v.title ?? "").trim();
  const precio = Number(v.price);
  return {
    id: v.id,
    productoId,
    inventarioId: v.inventoryItem?.id ?? "",
    titulo: /^default title$/i.test(titulo) ? "" : titulo,
    sku: String(v.sku ?? "").trim(),
    precio: v.price !== null && Number.isFinite(precio) ? precio : null,
    stock: typeof v.inventoryQuantity === "number" ? v.inventoryQuantity : null,
    controlaStock: v.inventoryItem?.tracked === true,
    vendeSinStock: v.inventoryPolicy === "CONTINUE" || v.inventoryItem?.tracked === false,
  };
}

function aProducto(p: NodoProducto, variantes: VarianteShopify[]): ProductoShopify {
  return {
    id: p.id,
    titulo: String(p.title ?? "").trim(),
    handle: p.handle,
    estado: p.status,
    enTiendaOnline: p.enTiendaOnline === true,
    urlPublica: p.onlineStoreUrl ?? "",
    stockTotal: typeof p.totalInventory === "number" ? p.totalInventory : null,
    actualizadoEn: p.updatedAt,
    variantes,
  };
}

// ─── Catálogo completo ───────────────────────────────────────────────────────

const VIGENCIA_CACHE_MS = 2 * 60 * 1000;
let cache: { productos: ProductoShopify[]; leidoEn: number } | null = null;
let leyendo: Promise<ProductoShopify[]> | null = null;

async function leerTodo(): Promise<ProductoShopify[]> {
  const { publicacionTiendaOnline } = configShopify();
  const productos = new Map<string, { nodo: NodoProducto; variantes: VarianteShopify[] }>();
  let cursor: string | null = null;
  for (let pagina = 0; pagina < 200; pagina++) {
    const datos: {
      productVariants: { pageInfo: { hasNextPage: boolean; endCursor: string | null }; nodes: Array<NodoVariante & { product: NodoProducto }> };
    } = await shopifyGraphQL(
      `query Catalogo($cursor: String, $tiendaOnline: ID!) {
        productVariants(first: 200, after: $cursor) {
          pageInfo { hasNextPage endCursor }
          nodes { ${CAMPOS_VARIANTE} product { ${CAMPOS_PRODUCTO} } }
        }
      }`,
      { cursor, tiendaOnline: publicacionTiendaOnline }
    );
    for (const nodo of datos.productVariants.nodes) {
      const actual = productos.get(nodo.product.id) ?? { nodo: nodo.product, variantes: [] };
      actual.variantes.push(aVariante(nodo, nodo.product.id));
      productos.set(nodo.product.id, actual);
    }
    if (!datos.productVariants.pageInfo.hasNextPage) break;
    cursor = datos.productVariants.pageInfo.endCursor;
  }
  return Array.from(productos.values()).map(({ nodo, variantes }) => aProducto(nodo, variantes));
}

/** Todo el catálogo de Shopify (productos con sus variantes). */
export async function leerCatalogoShopify(opciones: { fresco?: boolean } = {}): Promise<ProductoShopify[]> {
  if (!opciones.fresco && cache && Date.now() - cache.leidoEn < VIGENCIA_CACHE_MS) return cache.productos;
  if (!leyendo) {
    leyendo = leerTodo()
      .then((productos) => { cache = { productos, leidoEn: Date.now() }; return productos; })
      .finally(() => { leyendo = null; });
  }
  return leyendo;
}

function actualizarEnCache(producto: ProductoShopify) {
  if (!cache) return;
  const i = cache.productos.findIndex((p) => p.id === producto.id);
  if (i >= 0) cache.productos[i] = producto;
}

// ─── Un producto (indicador de la ficha) ─────────────────────────────────────

/** Un producto por su ID. null = ya no existe en Shopify. */
export async function leerProductoShopify(id: string): Promise<ProductoShopify | null> {
  const { publicacionTiendaOnline } = configShopify();
  const datos = await shopifyGraphQL<{ product: (NodoProducto & { variants: { nodes: NodoVariante[] } }) | null }>(
    `query Producto($id: ID!, $tiendaOnline: ID!) {
      product(id: $id) { ${CAMPOS_PRODUCTO} variants(first: 50) { nodes { ${CAMPOS_VARIANTE} } } }
    }`,
    { id, tiendaOnline: publicacionTiendaOnline }
  );
  if (!datos.product) return null;
  const producto = aProducto(datos.product, datos.product.variants.nodes.map((v) => aVariante(v, datos.product!.id)));
  actualizarEnCache(producto);
  return producto;
}

/** Variantes que tienen EXACTAMENTE este SKU (búsqueda de Shopify + comparación exacta). */
export async function variantesConSkuShopify(skuBuscado: string): Promise<Array<{ id: string; productoId: string; titulo: string; sku: string }>> {
  const sku = normalizarSku(skuBuscado);
  if (!sku) return [];
  const datos = await shopifyGraphQL<{ productVariants: { nodes: Array<{ id: string; sku: string | null; product: { id: string; title: string } }> } }>(
    `query PorSku($q: String!) { productVariants(first: 20, query: $q) { nodes { id sku product { id title } } } }`,
    { q: `sku:"${sku.replace(/"/g, "")}"` }
  );
  return datos.productVariants.nodes
    .filter((v) => normalizarSku(v.sku) === sku)
    .map((v) => ({ id: v.id, productoId: v.product.id, titulo: v.product.title, sku: String(v.sku ?? "") }));
}

// ─── Escritura: SKU de una variante ──────────────────────────────────────────

/**
 * Cambia el SKU de una o varias variantes de UN producto (vive en su
 * inventoryItem), en una sola llamada. Solo toca el SKU: precio, stock,
 * estado y canales quedan como están. Devuelve el SKU que quedó en Shopify.
 */
export async function cambiarSkuVariantesShopify(input: { productoId: string; varianteIds: string[]; sku: string }): Promise<string> {
  const sku = normalizarSku(input.sku);
  if (!sku) throw new ErrorShopify("Falta el SKU.", "usuario");
  if (!input.varianteIds.length) throw new ErrorShopify("Falta la variante.", "usuario");
  const datos = await shopifyGraphQL<{
    productVariantsBulkUpdate: { productVariants: Array<{ id: string; sku: string | null }> | null; userErrors: Array<{ field?: string[]; message: string }> };
  }>(
    `mutation CambiarSku($productId: ID!, $variants: [ProductVariantsBulkInput!]!) {
      productVariantsBulkUpdate(productId: $productId, variants: $variants) {
        productVariants { id sku }
        userErrors { field message }
      }
    }`,
    { productId: input.productoId, variants: input.varianteIds.map((id) => ({ id, inventoryItem: { sku } })) },
    // Una mutación no se repite a ciegas: si falla, la persona decide.
    { intentos: 2 }
  );
  const r = datos.productVariantsBulkUpdate;
  if (r.userErrors?.length) throw new ErrorShopify(`Shopify no cambió el SKU: ${textoErrores(r.userErrors)}`, "usuario");
  const quedaron = new Map((r.productVariants ?? []).map((v) => [v.id, normalizarSku(v.sku)]));
  if (!input.varianteIds.every((id) => quedaron.get(id) === sku)) throw new ErrorShopify("Shopify no confirmó el SKU nuevo.", "graphql");
  if (cache) {
    for (const p of cache.productos) for (const v of p.variantes) if (input.varianteIds.includes(v.id)) v.sku = sku;
  }
  return sku;
}

// ─── Etapa 2: inventario por sucursal y escrituras de la sincronización ──────

type ErroresUsuario = Array<{ field?: string[] | null; message: string; code?: string | null }>;

function revisarErrores(errores: ErroresUsuario | null | undefined, que: string) {
  if (errores?.length) throw new ErrorShopify(`Shopify no ${que}: ${textoErrores(errores)}`, "usuario");
}

export type InventarioPorSucursal = { enTienda: number | null; comprometidas: number; enOtras: number };

/** Disponible y comprometido (pedidos web sin despachar) en la sucursal de la tienda (null = no activado ahí) y disponible en las demás, por inventoryItem. */
export async function leerInventariosShopify(inventarioIds: string[]): Promise<Map<string, InventarioPorSucursal>> {
  const { sucursalTienda } = configShopify();
  const salida = new Map<string, InventarioPorSucursal>();
  const ids = Array.from(new Set(inventarioIds.filter(Boolean)));
  for (let i = 0; i < ids.length; i += 100) {
    const datos = await shopifyGraphQL<{
      nodes: Array<{ id: string; inventoryLevels?: { nodes: Array<{ location: { id: string }; quantities: Array<{ name: string; quantity: number }> }> } } | null>;
    }>(
      `query Inventarios($ids: [ID!]!) {
        nodes(ids: $ids) { ... on InventoryItem { id inventoryLevels(first: 10) { nodes { location { id } quantities(names: ["available", "committed"]) { name quantity } } } } }
      }`,
      { ids: ids.slice(i, i + 100) }
    );
    for (const nodo of datos.nodes) {
      if (!nodo?.id) continue;
      let enTienda: number | null = null;
      let comprometidas = 0;
      let enOtras = 0;
      for (const nivel of nodo.inventoryLevels?.nodes ?? []) {
        const disponible = nivel.quantities.find((q) => q.name === "available")?.quantity ?? 0;
        if (nivel.location.id === sucursalTienda) {
          enTienda = disponible;
          comprometidas = Math.max(0, nivel.quantities.find((q) => q.name === "committed")?.quantity ?? 0);
        } else enOtras += Math.max(0, disponible);
      }
      salida.set(nodo.id, { enTienda, comprometidas, enOtras });
    }
  }
  return salida;
}

/** Precio y "no vender sin stock" de variantes de UN producto. Solo cambia lo que se pide. */
export async function actualizarVariantesShopify(productoId: string, cambios: Array<{ id: string; precio?: number; bloquearSinStock?: boolean }>): Promise<void> {
  const variantes = cambios
    .filter((c) => c.precio !== undefined || c.bloquearSinStock)
    .map((c) => ({
      id: c.id,
      ...(c.precio !== undefined ? { price: c.precio.toFixed(2) } : {}),
      ...(c.bloquearSinStock ? { inventoryPolicy: "DENY", inventoryItem: { tracked: true } } : {}),
    }));
  if (!variantes.length) return;
  const datos = await shopifyGraphQL<{ productVariantsBulkUpdate: { userErrors: ErroresUsuario } }>(
    `mutation ActualizarVariantes($productId: ID!, $variants: [ProductVariantsBulkInput!]!) {
      productVariantsBulkUpdate(productId: $productId, variants: $variants) { userErrors { field message } }
    }`,
    { productId: productoId, variants: variantes },
    { intentos: 2 }
  );
  revisarErrores(datos.productVariantsBulkUpdate.userErrors, "actualizó el precio");
}

/** Activa el artículo en la sucursal de la tienda con su stock inicial. */
export async function activarEnTiendaShopify(inventarioId: string, disponible: number): Promise<void> {
  const { sucursalTienda } = configShopify();
  const datos = await shopifyGraphQL<{ inventoryActivate: { userErrors: ErroresUsuario } }>(
    `mutation Activar($inventoryItemId: ID!, $locationId: ID!, $available: Int, $clave: String!) {
      inventoryActivate(inventoryItemId: $inventoryItemId, locationId: $locationId, available: $available) @idempotent(key: $clave) { userErrors { field message } }
    }`,
    { inventoryItemId: inventarioId, locationId: sucursalTienda, available: Math.max(0, Math.trunc(disponible)), clave: randomUUID() },
    { intentos: 2 }
  );
  revisarErrores(datos.inventoryActivate.userErrors, "activó el artículo en la tienda");
}

export type ResultadoStock = "ok" | "cambio_en_shopify";

/**
 * Fija el disponible en la sucursal de la tienda SOLO si Shopify todavía tiene
 * el número que leímos (`de`). Si en el medio hubo una venta en la web, Shopify
 * lo rechaza ("cambio_en_shopify") y la próxima pasada lo vuelve a calcular:
 * nunca se pisa una venta.
 */
export async function fijarStockShopify(inventarioId: string, de: number, a: number): Promise<ResultadoStock> {
  const { sucursalTienda } = configShopify();
  const datos = await shopifyGraphQL<{ inventorySetQuantities: { userErrors: ErroresUsuario } }>(
    `mutation FijarStock($input: InventorySetQuantitiesInput!, $clave: String!) {
      inventorySetQuantities(input: $input) @idempotent(key: $clave) { userErrors { code field message } }
    }`,
    {
      input: {
        name: "available",
        reason: "correction",
        quantities: [{ inventoryItemId: inventarioId, locationId: sucursalTienda, quantity: Math.max(0, Math.trunc(a)), changeFromQuantity: de }],
      },
      clave: randomUUID(),
    },
    { intentos: 2 }
  );
  const errores = datos.inventorySetQuantities.userErrors ?? [];
  if (errores.some((e) => e.code === "CHANGE_FROM_QUANTITY_STALE")) return "cambio_en_shopify";
  revisarErrores(errores, "cambió el stock");
  return "ok";
}

/** Archiva un producto (deja de venderse en todos los canales; no se borra). */
export async function archivarProductoShopify(productoId: string): Promise<void> {
  const datos = await shopifyGraphQL<{ productUpdate: { product: { id: string; status: string } | null; userErrors: ErroresUsuario } }>(
    `mutation Archivar($product: ProductUpdateInput!) {
      productUpdate(product: $product) { product { id status } userErrors { field message } }
    }`,
    { product: { id: productoId, status: "ARCHIVED" } },
    { intentos: 2 }
  );
  revisarErrores(datos.productUpdate.userErrors, "archivó el producto");
  if (datos.productUpdate.product?.status !== "ARCHIVED") throw new ErrorShopify("Shopify no confirmó el archivo.", "graphql");
  if (cache) {
    const p = cache.productos.find((x) => x.id === productoId);
    if (p) p.estado = "ARCHIVED";
  }
}
