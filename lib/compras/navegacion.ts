import type { ClaveSituacion } from "./reglas";

export type PestanaCompra = "por_comprar" | "en_camino" | "llego" | "cerradas";

export function pestanaDeSolicitud(clave: ClaveSituacion): PestanaCompra {
  if (clave === "esperando_pago" || clave === "falta_pedir") return "por_comprar";
  if (clave === "falta_pagar_proveedor" || clave === "en_camino") return "en_camino";
  if (clave === "llego") return "llego";
  return "cerradas";
}

export function enlaceSolicitudCompra(id: string): string {
  const codificado = encodeURIComponent(id);
  return `/shipping-v2/compras?solicitud=${codificado}#solicitud-${codificado}`;
}
