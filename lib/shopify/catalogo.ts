import "server-only";

// Shopify — lectura del catálogo y las pocas escrituras de esta etapa.
// Todo pasa por shopifyGraphQL (cliente.ts).
//
// Lectura completa: por VARIANTES (productVariants, 200 por página): una
// tienda de ~1.000 productos se lee en ~5 consultas en vez de ~40. Se guarda
// 2 minutos en memoria para que la pantalla de vínculos no relea todo tras
// cada confirmación.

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
