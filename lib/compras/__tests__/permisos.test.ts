import assert from "node:assert/strict";
import type { StaffSession } from "@/lib/session";
import { staffShippingV2Access, tecnicoShippingV2Access, noShippingV2Access } from "@/lib/shipping-v2/access";
import { puedeVerSolicitudesCompra } from "../permisos";

function sesion(rol: string, appsPermitidas = ["Técnicos", "Shipping"]): StaffSession {
  return {
    user: { userId: "test", nombre: "Prueba", email: "test@example.test", rol, appsPermitidas, pantallasRestringidas: {}, camposRestringidos: {} },
    expiresAt: "2026-12-01T00:00:00Z",
  };
}

const acceso = staffShippingV2Access();
assert.equal(puedeVerSolicitudesCompra(sesion("Staff"), acceso), true,
  "Staff puede abrir una solicitud de un repuesto físico sin necesitar una licencia digital");
assert.equal(puedeVerSolicitudesCompra(sesion("Administrador"), { ...acceso, isSiteAdmin: true }), true);
assert.equal(puedeVerSolicitudesCompra(sesion("Staff", ["Técnicos"]), acceso), false,
  "El enlace no concede acceso a Shipping a quien no lo tiene");
const restringida = sesion("Staff");
restringida.user.pantallasRestringidas = { "shipping-v2": ["compras"] };
assert.equal(puedeVerSolicitudesCompra(restringida, acceso), false,
  "La restricción de la pantalla se aplica igual en la bandeja y en el enlace");
assert.equal(puedeVerSolicitudesCompra(sesion("Técnico"), tecnicoShippingV2Access()), false);
assert.equal(puedeVerSolicitudesCompra(sesion("Proveedor"), { ...acceso, mode: "provider", providerId: "recPROV" }), false);
assert.equal(puedeVerSolicitudesCompra(sesion("Staff"), noShippingV2Access()), false);
assert.equal(puedeVerSolicitudesCompra(sesion("Staff"), undefined), false);
assert.equal(puedeVerSolicitudesCompra(null, acceso), false);
console.log("Solicitudes de compra: acceso independiente de licencias y permisos conservados OK");
