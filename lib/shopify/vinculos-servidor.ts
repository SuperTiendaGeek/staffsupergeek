import "server-only";

// Shopify ↔ portal: la pantalla "Anuncios → Shopify" y el indicador de la
// ficha (30-nov-2026). Junta el catálogo de Shopify (catalogo.ts), los SKU del
// portal y los vínculos guardados (Shipping Publicaciones, vía
// shipping-v2/airtable.ts) y aplica las reglas puras (emparejar.ts, filas.ts).
//
// Un SKU del portal va con UN producto de Shopify y puede cubrir varias de sus
// variantes (los colores de ACC-000142). Vincular = 1) dejar en Shopify el SKU
// del portal en esas variantes y 2) guardar los IDs en el anuncio de Shopify
// del SKU. En ese orden: si lo segundo falla, al recargar las variantes ya
// tienen el SKU del portal y aparecen como "Seguros"; nada queda a medias sin verse.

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
import { cambiarSkuVariantesShopify, leerCatalogoShopify, leerProductoShopify, variantesConSkuShopify, type ProductoShopify } from "./catalogo";
import { emparejarCatalogo, type EstadoEmparejamiento, type ResultadoEmparejamiento, type VinculoExistente } from "./emparejar";
import { agruparFilas, type FilaAgrupada } from "./filas";
import { estadoEnElCanal, indicadorShopify, mismoSku, normalizarSku, urlAdminProducto, type EstadoProductoShopify, type IndicadorShopify } from "./reglas";

export type FilaVinculoShopify = FilaAgrupada & {
  estadoProducto: EstadoProductoShopify;
  indicador: IndicadorShopify;
  urlAdmin: string;
  /** Anuncio del portal que guarda el vínculo (si alguna variante de la fila está vinculada). */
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
    let variantes = p.variantesIdCanal ?? [];
    // Un vínculo hecho a mano solo con el producto vale si ese producto tiene una sola variante.
    if (!variantes.length) {
      const producto = catalogo.find((x) => x.id === p.idCanal);
      if (producto?.variantes.length === 1) variantes = [producto.variantes[0].id];
    }
    for (const varianteId of variantes) lista.push({ sku: p.sku, productoId: p.idCanal, varianteId, publicacionId: p.id });
  }
  return lista;
}

export async function vistaVinculosShopify(opciones: { fresco?: boolean } = {}): Promise<VistaVinculosShopify> {
  const [catalogo, productos, publicaciones] = await Promise.all([
    leerCatalogoShopify({ fresco: opciones.fresco }),
    getShippingV2ProductosParaShopify(),
    getShippingV2PublicacionesShopify(),
  ]);
  const vinculos = vinculosGuardados(publicaciones, catalogo);
  const publicacionDeVariante = new Map(vinculos.map((v) => [v.varianteId, v.publicacionId]));
  const resultados = emparejarCatalogo(
    catalogo.flatMap((producto) =>
      producto.variantes.map((variante) => ({
        productoId: producto.id,
        varianteId: variante.id,
        titulo: variante.titulo && producto.variantes.length > 1 ? `${producto.titulo} · ${variante.titulo}` : producto.titulo,
        sku: variante.sku,
        precio: variante.precio,
      }))
    ),
    productos,
    vinculos
  );
  const resultadoDe = new Map<string, ResultadoEmparejamiento>(resultados.map((r) => [r.varianteId, r]));
  const porId = new Map(catalogo.map((p) => [p.id, p]));
  const { tienda } = configShopify();

  const filas: FilaVinculoShopify[] = agruparFilas(
    catalogo.map((p) => ({
      id: p.id,
      titulo: p.titulo,
      variantes: p.variantes.map((v) => ({ id: v.id, titulo: v.titulo, sku: v.sku, precio: v.precio, stock: v.stock, vendeSinStock: v.vendeSinStock, inventarioId: v.inventarioId })),
    })),
    (id) => resultadoDe.get(id)!
  ).map((fila) => {
    const producto = porId.get(fila.productoId)!;
    return {
      ...fila,
      estadoProducto: producto.estado,
      indicador: indicadorShopify({ status: producto.estado, enTiendaOnline: producto.enTiendaOnline }),
      urlAdmin: urlAdminProducto(tienda, producto.id),
      publicacionId: fila.variantes.map((v) => publicacionDeVariante.get(v.id)).find(Boolean),
    };
  });

  const conteo: Record<EstadoEmparejamiento, number> = { vinculado: 0, seguro: 0, revisar: 0, sin_candidato: 0 };
  for (const f of filas) if (f.estadoProducto !== "ARCHIVED") conteo[f.resultado.estado]++;
  return {
    filas,
    conteo,
    portal: productos.map((p) => ({ sku: p.sku, nombre: p.nombre, precio: p.precio, stock: p.stock })).sort((a, b) => a.sku.localeCompare(b.sku)),
    leidoEn: new Date().toISOString(),
  };
}

export type ResultadoVincular = {
  publicacion: Publicacion;
  skuShopify: string;
  skuCorregido: boolean;
};

/** Vincula una o varias variantes de UN producto de Shopify con un SKU del portal y deja en Shopify el SKU del portal. */
export async function vincularShopify(
  input: { sku: string; productoId: string; varianteIds: string[] },
  options: { actor: string; access: ShippingV2AccessContext }
): Promise<ResultadoVincular> {
  const sku = normalizarSku(input.sku);
  if (!sku) throw new Error("Falta el SKU del portal.");
  const ids = Array.from(new Set(input.varianteIds.filter(Boolean)));
  if (!ids.length) throw new Error("Falta la variante de Shopify.");

  // Lo que hay HOY en Shopify (no el caché): el SKU pudo cambiar desde que se abrió la pantalla.
  const producto = await leerProductoShopify(input.productoId);
  if (!producto) throw new Error("Ese producto ya no existe en Shopify.");
  const variantes = producto.variantes.filter((v) => ids.includes(v.id));
  if (variantes.length !== ids.length) throw new Error("Alguna variante ya no existe en Shopify. Actualiza la pantalla.");

  // Antes de tocar Shopify: el SKU existe en el portal y no está vinculado a OTRO producto.
  const [delSku, unidades] = await Promise.all([getShippingV2PublicacionesDeSku(sku), getShippingV2ItemsDelSku(sku, options.access)]);
  if (!unidades.length) throw new Error(`${sku} no existe en el portal.`);
  const anuncio = delSku.find((p) => p.canal === "Shopify" && p.alcance === "Producto");
  if (anuncio?.idCanal && anuncio.idCanal !== producto.id) {
    throw new Error(`${sku} ya está vinculado a otro producto de Shopify. Desvincúlalo primero.`);
  }

  const porCorregir = variantes.filter((v) => !mismoSku(v.sku, sku));
  let skuAntes: string | undefined;
  if (porCorregir.length) {
    // Ningún OTRO producto de Shopify debe quedar con el mismo SKU (las variantes del mismo producto sí lo comparten).
    const otro = (await variantesConSkuShopify(sku)).find((v) => v.productoId !== producto.id);
    if (otro) throw new Error(`En Shopify, «${otro.titulo}» ya tiene el SKU ${sku}. Corrígelo o vincula ese producto.`);
    skuAntes = Array.from(new Set(porCorregir.map((v) => v.sku.trim()).filter(Boolean))).join(", ");
    await cambiarSkuVariantesShopify({ productoId: producto.id, varianteIds: porCorregir.map((v) => v.id), sku });
  }

  const publicacion = await guardarVinculoShopifyShippingV2(
    {
      sku,
      productoId: producto.id,
      varianteIds: variantes.map((v) => v.id),
      inventarioIds: variantes.map((v) => v.inventarioId).filter(Boolean),
      titulo: producto.titulo,
      precio: variantes[0]?.precio ?? null,
      enlace: producto.urlPublica,
      estadoCanal: estadoEnElCanal({ status: producto.estado, enTiendaOnline: producto.enTiendaOnline }),
      skuAntes,
    },
    options
  );
  return { publicacion, skuShopify: sku, skuCorregido: porCorregir.length > 0 };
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
  /** SKU distintos de las variantes vinculadas. */
  skus: string[];
  precio: number | null;
  /** Suma de las variantes vinculadas (todos los colores). */
  stock: number | null;
  variantes: number;
  vendeSinStock: boolean;
  actualizadoEn: string;
};

/** Estado en vivo de un producto vinculado (para la tarjeta "Publicaciones"). */
export async function estadoShopifyParaFicha(productoId: string, varianteIds: string[] = []): Promise<EstadoShopifyFicha> {
  const { tienda } = configShopify();
  const urlAdmin = urlAdminProducto(tienda, productoId);
  const producto = await leerProductoShopify(productoId);
  if (!producto) return { indicador: indicadorShopify(null), urlAdmin, urlPublica: "", titulo: "", skus: [], precio: null, stock: null, variantes: 0, vendeSinStock: false, actualizadoEn: "" };
  const elegidas = producto.variantes.filter((v) => varianteIds.includes(v.id));
  const variantes = elegidas.length ? elegidas : producto.variantes;
  const precios = variantes.map((v) => v.precio).filter((p): p is number => p !== null);
  const stocks = variantes.map((v) => v.stock).filter((s): s is number => s !== null);
  return {
    indicador: indicadorShopify({ status: producto.estado, enTiendaOnline: producto.enTiendaOnline }),
    urlAdmin,
    urlPublica: producto.urlPublica,
    titulo: producto.titulo,
    skus: Array.from(new Set(variantes.map((v) => v.sku.trim()).filter(Boolean))),
    precio: precios.length ? Math.min(...precios) : null,
    stock: stocks.length ? stocks.reduce((a, b) => a + b, 0) : null,
    variantes: variantes.length,
    vendeSinStock: variantes.some((v) => v.vendeSinStock),
    actualizadoEn: producto.actualizadoEn,
  };
}
