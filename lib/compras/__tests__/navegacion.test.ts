import assert from "node:assert/strict";
import { enlaceSolicitudCompra, pestanaDeSolicitud } from "../navegacion";

const url = new URL(enlaceSolicitudCompra("recSOL35"), "https://staff.example.test");
assert.equal(url.pathname, "/shipping-v2/compras");
assert.equal(url.searchParams.get("solicitud"), "recSOL35");
assert.equal(url.hash, "#solicitud-recSOL35", "El enlace apunta a la solicitud exacta, sin iniciar una compra");
for (const id of ["recSOL35", "espacio & otro#id"]) {
  const u = new URL(enlaceSolicitudCompra(id), "https://staff.example.test");
  assert.equal(u.searchParams.get("solicitud"), id);
  assert.equal(decodeURIComponent(u.hash.slice(1)), `solicitud-${id}`);
}
assert.equal(pestanaDeSolicitud("falta_pedir"), "por_comprar");
assert.equal(pestanaDeSolicitud("esperando_pago"), "por_comprar");
assert.equal(pestanaDeSolicitud("falta_pagar_proveedor"), "en_camino");
assert.equal(pestanaDeSolicitud("en_camino"), "en_camino");
assert.equal(pestanaDeSolicitud("llego"), "llego");
assert.equal(pestanaDeSolicitud("entregado"), "cerradas");
assert.equal(pestanaDeSolicitud("cancelado"), "cerradas");
console.log("Solicitudes: enlace exacto y pestaña según el estado real OK");
