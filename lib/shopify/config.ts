import "server-only";

// Shopify (app "STAFF SUPER GEEK", tienda SUPER TIENDA GEEK) — UN SOLO PUNTO
// de lectura de la configuración (30-nov-2026).
//
// Variables del servidor (los valores nunca se imprimen, ni van al
// navegador, ni al repo; nunca con prefijo NEXT_PUBLIC_):
//   SHOPIFY_SHOP=f35bf0-3d                  subdominio (también es el "handle" del admin)
//   SHOPIFY_SHOP_DOMAIN=f35bf0-3d.myshopify.com
//   SHOPIFY_API_VERSION=2026-10             versión fija de la API Admin GraphQL
//   SHOPIFY_CLIENT_ID, SHOPIFY_CLIENT_SECRET
//   SHOPIFY_PUBLICACION_TIENDA_ONLINE       (opcional) Publication ID del canal Online Store
//   SHOPIFY_SUCURSAL_TIENDA                 (opcional) Location ID que recibe el stock (Otavalo)
//
// El token se pide con client_credentials (dura ~24 h, sin refresh token) y
// vive solo en memoria del servidor: ver cliente.ts.

/** Canal "Online Store" de SUPER TIENDA GEEK (verificado por API el 30-oct-2026). */
const PUBLICACION_TIENDA_ONLINE = "gid://shopify/Publication/134449791225";
/** Sucursal "Calle Vicente Ramón Roca & Calle Cristóbal Colón" (Otavalo): recibe el stock del portal (dueño, 30-nov-2026). */
const SUCURSAL_TIENDA = "gid://shopify/Location/77488357625";

export type ConfigShopify = {
  configurado: boolean;
  /** Subdominio: f35bf0-3d */
  tienda: string;
  /** f35bf0-3d.myshopify.com */
  dominio: string;
  version: string;
  clientId: string;
  clientSecret: string;
  publicacionTiendaOnline: string;
  sucursalTienda: string;
};

function leer(nombre: string) {
  return String(process.env[nombre] ?? "").trim();
}

export function configShopify(): ConfigShopify {
  const dominio = leer("SHOPIFY_SHOP_DOMAIN") || (leer("SHOPIFY_SHOP") ? `${leer("SHOPIFY_SHOP")}.myshopify.com` : "");
  const tienda = leer("SHOPIFY_SHOP") || dominio.replace(/\.myshopify\.com$/i, "");
  const clientId = leer("SHOPIFY_CLIENT_ID");
  const clientSecret = leer("SHOPIFY_CLIENT_SECRET");
  return {
    configurado: Boolean(dominio && clientId && clientSecret),
    tienda,
    dominio,
    version: leer("SHOPIFY_API_VERSION") || "2026-10",
    clientId,
    clientSecret,
    publicacionTiendaOnline: leer("SHOPIFY_PUBLICACION_TIENDA_ONLINE") || PUBLICACION_TIENDA_ONLINE,
    sucursalTienda: leer("SHOPIFY_SUCURSAL_TIENDA") || SUCURSAL_TIENDA,
  };
}

export function shopifyDisponible() {
  return configShopify().configurado;
}
