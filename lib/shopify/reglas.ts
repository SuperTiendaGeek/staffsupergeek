// Shopify — reglas puras (sin red, sin variables de entorno). Con pruebas en
// __tests__/reglas.test.ts.
//
// "Activo" y "publicado en un canal" son cosas distintas en Shopify: un
// producto ACTIVE puede no estar en la tienda online. El indicador de la ficha
// junta las dos cosas en UNA etiqueta corta.

export type EstadoProductoShopify = "ACTIVE" | "DRAFT" | "ARCHIVED" | "UNLISTED";

export type TonoIndicador = "verde" | "naranja" | "gris" | "rojo";

export type IndicadorShopify = {
  clave: "en_tienda" | "oculto" | "no_listado" | "borrador" | "archivado" | "eliminado" | "sin_conexion";
  etiqueta: string;
  tono: TonoIndicador;
  /** Texto del tooltip. */
  detalle: string;
};

/** gid://shopify/Product/123 → "123". Acepta también el número suelto. */
export function idNumerico(id: string | null | undefined): string {
  const t = String(id ?? "").trim();
  const m = /(\d+)\s*$/.exec(t);
  return m ? m[1] : "";
}

export function gidProducto(id: string): string {
  const n = idNumerico(id);
  return n ? `gid://shopify/Product/${n}` : "";
}

export function gidVariante(id: string): string {
  const n = idNumerico(id);
  return n ? `gid://shopify/ProductVariant/${n}` : "";
}

/** Enlace para EDITAR el anuncio en el admin de Shopify. */
export function urlAdminProducto(tienda: string, productoId: string): string {
  const n = idNumerico(productoId);
  const t = String(tienda ?? "").trim().replace(/\.myshopify\.com$/i, "");
  return n && t ? `https://admin.shopify.com/store/${encodeURIComponent(t)}/products/${n}` : "";
}

/** SKU comparable: sin espacios a los lados, en mayúsculas. Vacío = sin SKU. */
export function normalizarSku(sku: string | null | undefined): string {
  return String(sku ?? "").trim().replace(/\s+/g, "").toUpperCase();
}

export function mismoSku(a: string | null | undefined, b: string | null | undefined) {
  const x = normalizarSku(a);
  return Boolean(x) && x === normalizarSku(b);
}

/** El indicador de la ficha a partir del estado del producto y de si está en la tienda online. */
export function indicadorShopify(
  producto: { status: EstadoProductoShopify | string; enTiendaOnline: boolean } | null,
  opciones: { error?: boolean } = {}
): IndicadorShopify {
  if (opciones.error) return { clave: "sin_conexion", etiqueta: "Sin conexión", tono: "gris", detalle: "No se pudo leer Shopify ahora." };
  if (!producto) return { clave: "eliminado", etiqueta: "No existe", tono: "rojo", detalle: "El producto vinculado ya no existe en Shopify." };
  const status = String(producto.status).toUpperCase();
  if (status === "ARCHIVED") return { clave: "archivado", etiqueta: "Archivado", tono: "gris", detalle: "Archivado en Shopify: no se vende en ningún canal." };
  if (status === "DRAFT") return { clave: "borrador", etiqueta: "Borrador", tono: "gris", detalle: "Borrador en Shopify: oculto en todos los canales." };
  if (status === "UNLISTED") return { clave: "no_listado", etiqueta: "No listado", tono: "naranja", detalle: "Activo pero solo con enlace directo: no sale en búsquedas ni colecciones." };
  if (!producto.enTiendaOnline) return { clave: "oculto", etiqueta: "Oculto en la web", tono: "naranja", detalle: "Activo en Shopify, pero no publicado en la tienda online." };
  return { clave: "en_tienda", etiqueta: "En la web", tono: "verde", detalle: "Activo y publicado en la tienda online." };
}

/** "Estado en el canal" de Shipping Publicaciones (Activo · Pausado · Cerrado). */
export function estadoEnElCanal(producto: { status: EstadoProductoShopify | string; enTiendaOnline: boolean } | null): "Activo" | "Pausado" | "Cerrado" {
  const i = indicadorShopify(producto);
  if (i.clave === "en_tienda") return "Activo";
  if (i.clave === "archivado" || i.clave === "eliminado") return "Cerrado";
  return "Pausado";
}

// ─── Token (client_credentials, sin refresh token) ───────────────────────────

/** Se pide otro token cuando le quedan menos de 5 minutos. */
export const MARGEN_TOKEN_MS = 5 * 60 * 1000;

export function tokenVigente(token: { expiraEn: number } | null, ahora = Date.now()): boolean {
  return Boolean(token) && (token as { expiraEn: number }).expiraEn - MARGEN_TOKEN_MS > ahora;
}

/** expires_in (segundos) → instante de vencimiento. Sin dato: 23 h. */
export function venceEn(expiresIn: unknown, ahora = Date.now()): number {
  const s = Number(expiresIn);
  return ahora + (Number.isFinite(s) && s > 0 ? s : 23 * 3600) * 1000;
}

// ─── Límite de costo de GraphQL ─────────────────────────────────────────────

export type EstadoLimite = { maximumAvailable: number; currentlyAvailable: number; restoreRate: number };

/** Cuánto esperar antes de repetir una consulta rechazada por THROTTLED. */
export function esperaPorLimite(costo: number, limite: EstadoLimite | null | undefined, intento = 0): number {
  const base = Math.min(8000, 500 * 2 ** intento);
  if (!limite || !(limite.restoreRate > 0)) return base;
  const falta = Math.max(0, (Number(costo) || 0) - (Number(limite.currentlyAvailable) || 0));
  return Math.min(10_000, Math.max(250, Math.ceil((falta / limite.restoreRate) * 1000) + 100));
}

/** Mensajes de error de Shopify sin datos sensibles (para pantalla y logs). */
export function textoErrores(errores: unknown): string {
  if (!Array.isArray(errores)) return "";
  return errores
    .map((e) => {
      const m = e && typeof e === "object" ? String((e as { message?: unknown }).message ?? "") : String(e);
      const campo = e && typeof e === "object" && Array.isArray((e as { field?: unknown }).field) ? ((e as { field: unknown[] }).field).join(".") : "";
      return [campo, m].filter(Boolean).join(": ");
    })
    .filter(Boolean)
    .join(" · ");
}
