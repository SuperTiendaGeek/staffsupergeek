import { canAccessApp } from "@/lib/apps";
import { puedeVerPantalla } from "@/lib/permissions/pantallas";
import type { StaffSession } from "@/lib/session";
import { perfilShippingV2 } from "@/lib/shipping-v2/access";
import type { ShippingV2AccessContext } from "@/types/shipping-v2";
import { puedeComprar } from "./reglas";

/** El mismo acceso para abrir la bandeja y para ofrecer su enlace en una orden. */
export function puedeVerSolicitudesCompra(
  session: StaffSession | null | undefined,
  access: ShippingV2AccessContext | undefined,
): boolean {
  return !!session && canAccessApp(session, "Shipping")
    && puedeVerPantalla(session.user.pantallasRestringidas ?? {}, "shipping-v2", "compras")
    && puedeComprar(perfilShippingV2(access));
}
