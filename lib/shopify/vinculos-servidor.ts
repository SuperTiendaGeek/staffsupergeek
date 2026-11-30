import "server-only";

// Shopify ↔ portal: la pantalla "Vincular Shopify" y el indicador de la ficha
// (30-nov-2026). Junta el catálogo de Shopify (catalogo.ts), los SKU del
// portal y los vínculos guardados (Shipping Publicaciones, vía
// shipping-v2/airtable.ts) y aplica el emparejador puro (emparejar.ts).
//
// Vincular = 1) corregir el SKU de la variante en Shopify al del portal (si
// hace falta) y 2) guardar los IDs en el anuncio de Shopify del SKU. En ese
// orden: si lo segundo falla, al volver a cargar la variante ya tiene el SKU
// del portal y aparece como "seguro", así que nada queda a medias sin verse.

import {
  getShippingV2ItemsDelSku,
  getShippingV2PublicacionesDeSku,
  getShippingV2PublicacionesShopify,
  getShippingV2ProductosParaShopify,
  guardarVinculoShopifyShippingV2,
  quitarVinculoShopifyShippingV2,
} from "@/lib/shipping-v2/airtable";
import type { Publicacion } from "@/lib/shipping-v2/publicaciones";
import type { ShippingV2AccessContext } from "@/types/shipping-v2";
import { configShopify } from "./config";
import { cambiarSkuVarianteShopify, leerCatalogoShopify, leerProductoShopify, variantesConSkuShopify, type ProductoShopify, type VarianteShopify } from "./catalogo";
import { contarEstados, emparejarCatalogo, type EstadoEmparejamiento, type ResultadoEmparejamiento, type VinculoExistente } from "./emparejar";
import { estadoEnElCanal, indicadorShopify, mismoSku, normalizarSku, urlAdminProducto, type EstadoProductoShopify, type IndicadorShopify } from "./reglas";

export type FilaVinculoShopify = {
  productoId: string;
  varianteId: string;
  titulo: string;
  tituloVariante: string;
  skuShopify: string;
  precio: number | null;
  stock: number | null;
  vendeSinStock: boolean;
  estadoProducto: EstadoProductoShopify;
  indicador: IndicadorShopify;
  urlAdmin: string;
  resultado: ResultadoEmparejamiento;
  /** Anuncio del portal que guarda el vínculo (si está vinculada). */
  publicacionId?: string;
};

export type ProductoPortalBreve = { sku: string; nombre: string; precio: number | null; stock: number };

export type VistaVinculosShopify = {
  filas: FilaVinculoShopify[];
  conteo: Record<EstadoEmparejamiento, number>;
  /** Para el buscador de "Otro SKU". */
  portal: ProductoPortalBreve[];
  leidoEn: string;
};

function vinculosGuardados(publicaciones: Publicacion[], catalogo: ProductoShopify[]): Array<VinculoExistente & { publicacionId: string }> {
  const lista: Array<VinculoExistente & { publicacionId: string }> = [];
  for (const p of publicaciones) {
    if (p.alcance !== "Producto" || !p.idCanal) continue;
    let varianteId = p.varianteIdCanal ?? "";
    // Un vínculo hecho a mano solo con el producto vale si ese producto tiene una sola variante.
    if (!varianteId) {
      const producto = catalogo.find((x) => x.id === p.idCanal);
      if (producto?.variantes.length === 1) varianteId = producto.variantes[0].id;
    }
    if (varianteId) lista.push({ sku: p.sku, productoId: p.idCanal, varianteId, publicacionId: p.id });
  }
  return lista;
}

function tituloParaEmparejar(producto: ProductoShopify, variante: VarianteShopify) {
  return variante.titulo && producto.variantes.length > 1 ? `${producto.titulo} · ${variante.titulo}` : producto.titulo;
}

export async function vistaVinculosShopify(opciones: { fresco?: boolean } = {}): Promise<VistaVinculosShopify> {
  const [catalogo, productos, publicaciones] = await Promise.all([
    leerCatalogoShopify({ fresco: opciones.fresco }),
    getShippingV2ProductosParaShopify(),
    getShippingV2PublicacionesShopify(),
  ]);
  const vinculos = vinculosGuardados(publicaciones, catalogo);
  const publicacionDeVariante = new Map(vinculos.map((v) => [v.varianteId, v.publicacionId]));
  const pares = catalogo.flatMap((producto) => producto.variantes.map((variante) => ({ producto, variante })));
  const resultados = emparejarCatalogo(
    pares.map(({ producto, variante }) => ({ productoId: producto.id, varianteId: variante.id, titulo: tituloParaEmparejar(producto, variante), sku: variante.sku, precio: variante.precio })),
    productos,
    vinculos
  );
  const { tienda } = configShopify();
  const filas: FilaVinculoShopify[] = pares.map(({ producto, variante }, i) => ({
    productoId: producto.id,
    varianteId: variante.id,
    titulo: producto.titulo,
    tituloVariante: producto.variantes.length > 1 ? variante.titulo : "",
    skuShopify: variante.sku,
    precio: variante.precio,
    stock: variante.stock,
    vendeSinStock: variante.vendeSinStock,
    estadoProducto: producto.estado,
    indicador: indicadorShopify({ status: producto.estado, enTiendaOnline: producto.enTiendaOnline }),
    urlAdmin: urlAdminProducto(tienda, producto.id),
    resultado: resultados[i],
    publicacionId: publicacionDeVariante.get(variante.id),
  }));
  return {
    filas,
    conteo: contarEstados(resultados.filter((_, i) => pares[i].producto.estado !== "ARCHIVED")),
    portal: productos
      .map((p) => ({ sku: p.sku, nombre: p.nombre, precio: p.precio, stock: p.stock }))
      .sort((a, b) => a.sku.localeCompare(b.sku)),
    leidoEn: new Date().toISOString(),
  };
}

export type ResultadoVincular = {
  publicacion: Publicacion;
  skuShopify: string;
  skuCorregido: boolean;
};

/** Vincula una variante de Shopify con un SKU del portal y deja en Shopify el SKU del portal. */
export async function vincularShopify(
  input: { sku: string; productoId: string; varianteId: string },
  options: { actor: string; access: ShippingV2AccessContext }
): Promise<ResultadoVincular> {
  const sku = normalizarSku(input.sku);
  if (!sku) throw new Error("Falta el SKU del portal.");

  // Lo que hay HOY en Shopify (no el caché): el SKU pudo cambiar desde que se abrió la pantalla.
  const producto = await leerProductoShopify(input.productoId);
  if (!producto) throw new Error("Ese producto ya no existe en Shopify.");
  const variante = producto.variantes.find((v) => v.id === input.varianteId);
  if (!variante) throw new Error("Esa variante ya no existe en Shopify.");

  // Antes de tocar Shopify: el SKU existe en el portal y no está vinculado a otra variante.
  const [delSku, unidades] = await Promise.all([getShippingV2PublicacionesDeSku(sku), getShippingV2ItemsDelSku(sku, options.access)]);
  if (!unidades.length) throw new Error(`${sku} no existe en el portal.`);
  const anuncio = delSku.find((p) => p.canal === "Shopify" && p.alcance === "Producto");
  if (anuncio?.varianteIdCanal && anuncio.varianteIdCanal !== variante.id) {
    throw new Error(`${sku} ya está vinculado a otro producto de Shopify. Desvincúlalo primero.`);
  }

  let skuAntes: string | undefined;
  let skuShopify = variante.sku;
  if (!mismoSku(variante.sku, sku)) {
    // Ningún otro producto de Shopify debe quedar con el mismo SKU.
    const otro = (await variantesConSkuShopify(sku)).find((v) => v.id !== variante.id);
    if (otro) throw new Error(`En Shopify, «${otro.titulo}» ya tiene el SKU ${sku}. Corrígelo o vincula ese producto.`);
    skuAntes = variante.sku;
    skuShopify = await cambiarSkuVarianteShopify({ productoId: producto.id, varianteId: variante.id, sku });
  }

  const publicacion = await guardarVinculoShopifyShippingV2(
    {
      sku,
      productoId: producto.id,
      varianteId: variante.id,
      inventarioId: variante.inventarioId,
      titulo: producto.titulo,
      precio: variante.precio,
      enlace: producto.urlPublica,
      estadoCanal: estadoEnElCanal({ status: producto.estado, enTiendaOnline: producto.enTiendaOnline }),
      skuAntes,
    },
    options
  );
  return { publicacion, skuShopify, skuCorregido: skuAntes !== undefined };
}

/** Quita el vínculo. El SKU que quedó en Shopify no se revierte (es el del portal). */
export async function desvincularShopify(publicacionId: string, options: { actor: string }): Promise<Publicacion> {
  return quitarVinculoShopifyShippingV2(publicacionId, options);
}

// ─── Indicador de la ficha ───────────────────────────────────────────────────

export type EstadoShopifyFicha = {
  indicador: IndicadorShopify;
  urlAdmin: string;
  urlPublica: string;
  titulo: string;
  sku: string;
  precio: number | null;
  stock: number | null;
  vendeSinStock: boolean;
  actualizadoEn: string;
};

/** Estado en vivo de un producto vinculado (para la tarjeta "Publicaciones"). */
export async function estadoShopifyParaFicha(productoId: string, varianteId?: string): Promise<EstadoShopifyFicha> {
  const { tienda } = configShopify();
  const urlAdmin = urlAdminProducto(tienda, productoId);
  const producto = await leerProductoShopify(productoId);
  if (!producto) return { indicador: indicadorShopify(null), urlAdmin, urlPublica: "", titulo: "", sku: "", precio: null, stock: null, vendeSinStock: false, actualizadoEn: "" };
  const variante = producto.variantes.find((v) => v.id === varianteId) ?? (producto.variantes.length === 1 ? producto.variantes[0] : undefined);
  return {
    indicador: indicadorShopify({ status: producto.estado, enTiendaOnline: producto.enTiendaOnline }),
    urlAdmin,
    urlPublica: producto.urlPublica,
    titulo: producto.titulo,
    sku: variante?.sku ?? "",
    precio: variante?.precio ?? null,
    stock: variante ? variante.stock : producto.stockTotal,
    vendeSinStock: variante ? variante.vendeSinStock : producto.variantes.some((v) => v.vendeSinStock),
    actualizadoEn: producto.actualizadoEn,
  };
}
