/**
 * Activos de la tienda (punto 4 de la auditoría, 8-oct-2026).
 * Ejecutar: npx tsx lib/shipping-v2/__tests__/activos.test.ts
 */
import {
  etiquetaComoActivo,
  evaluarDarDeBaja,
  evaluarPasarALaVenta,
  evaluarPasarAUsoLocal,
  evaluarRevertirBaja,
  requierePagoParteSeparada,
  situacionPago,
  valoresComoMercaderia,
  type ArticuloParaMovimiento,
} from "../activos";

let fallos = 0;
function assert(cond: boolean, msg: string) {
  if (!cond) { fallos++; console.error("✗", msg); } else console.log("✓", msg);
}
const ok = (r: { ok: boolean }) => r.ok;
const modo = (r: { ok: boolean; modo?: string }) => (r.ok ? r.modo : "error");

console.log("— Situación de pago —");
assert(situacionPago({ requierePago: false }) === "sin-pago", "Reajuste/regalo: no se debe");
assert(situacionPago({ requierePago: true, esRegalo: true }) === "sin-pago", "Regalo: no se debe");
assert(situacionPago({ requierePago: true }) === "falta-respaldo", "Compra sin pago registrado: falta respaldo");
assert(situacionPago({ requierePago: true, pagos: [{ estado: "Pendiente" }] }) === "pago-en-curso", "En un pago pendiente");
assert(situacionPago({ requierePago: true, pagos: [{ estado: "Anulado" }, { estado: "Pagado" }] }) === "pagado", "Pagado (el anulado no cuenta)");
assert(situacionPago({ requierePago: true, pagos: [{ estado: "Anulado" }] }) === "falta-respaldo", "Solo pagos anulados: vuelve a falta respaldo");

const laptop: ArticuloParaMovimiento = { sku: "LAP-1", usoLocal: false, recibido: true, estado: "Disponible", cantidad: 1, pago: "pagado" };
const cables: ArticuloParaMovimiento = { sku: "CAB-1", usoLocal: false, recibido: true, estado: "Disponible", cantidad: 5, pago: "pagado" };
const admin = { esAdministrador: true, motivo: "para la caja" };

console.log("\n— Pasar a uso local —");
assert(!ok(evaluarPasarAUsoLocal(laptop, { ...admin, cantidad: 1, esAdministrador: false })), "Solo Administrador");
assert(!ok(evaluarPasarAUsoLocal(laptop, { ...admin, cantidad: 1, motivo: "x" })), "Pide motivo");
assert(modo(evaluarPasarAUsoLocal(laptop, { ...admin, cantidad: 1 })) === "todo", "Laptop de 1 unidad: el mismo artículo pasa a activo");
assert(modo(evaluarPasarAUsoLocal(cables, { ...admin, cantidad: 2 })) === "separar", "2 de 5 cables: se separan");
assert(!ok(evaluarPasarAUsoLocal(cables, { ...admin, cantidad: 6 })), "No más de lo que hay");
assert(!ok(evaluarPasarAUsoLocal({ ...cables, cantidadReservada: 4 }, { ...admin, cantidad: 2 })), "Lo reservado para un cliente no se toca");
assert(!ok(evaluarPasarAUsoLocal({ ...laptop, usoLocal: true }, { ...admin, cantidad: 1 })), "Ya es activo");
assert(!ok(evaluarPasarAUsoLocal({ ...laptop, estado: "Vendido", cantidad: 0 }, { ...admin, cantidad: 1 })), "Vendido: no");
assert(modo(evaluarPasarAUsoLocal({ ...cables, recibido: false, estado: "En tránsito" }, { ...admin, cantidad: 5 })) === "todo", "En camino, todas las unidades: sí (al llegar será Uso local)");
assert(!ok(evaluarPasarAUsoLocal({ ...cables, recibido: false, estado: "En tránsito" }, { ...admin, cantidad: 2 })), "En camino, solo una parte: no");
assert(!ok(evaluarPasarAUsoLocal({ ...cables, pago: "pago-en-curso" }, { ...admin, cantidad: 2 })), "Separar con un pago en curso: no");
assert(modo(evaluarPasarAUsoLocal({ ...cables, pago: "falta-respaldo" }, { ...admin, cantidad: 2 })) === "separar", "Separar algo sin respaldo: sí (las dos partes siguen sin respaldo)");

console.log("\n— Packing histórico y separación de unidades —");
const adaptadores = { ...cables, sku: "ADP-000001", enPacking: true, estadoPacking: "Recibido", pago: "falta-respaldo" as const };
const separacion = evaluarPasarAUsoLocal(adaptadores, { ...admin, cantidad: 1 });
assert(separacion.ok && separacion.modo === "separar" && separacion.quedan === 4, "ADP-000001: 1 de 5 recibidos pasa a uso local pese al packing histórico");
for (const estadoPacking of ["En revisión", "Cerrado final"]) {
  assert(modo(evaluarPasarAUsoLocal({ ...adaptadores, estadoPacking }, { ...admin, cantidad: 1 })) === "separar", `Packing ${estadoPacking}: el artículo recibido se puede separar`);
}
for (const estadoPacking of ["En Proceso", "Cerrado", "En tránsito", "Con novedad", "Cancelado", "", "Desconocido"]) {
  assert(!ok(evaluarPasarAUsoLocal({ ...adaptadores, estadoPacking }, { ...admin, cantidad: 1 })), `Packing ${estadoPacking || "sin estado"}: se conserva el bloqueo`);
}
assert(!ok(evaluarPasarAUsoLocal({ ...adaptadores, estadoPacking: undefined }, { ...admin, cantidad: 1 })), "Packing sin consultar: no se supone recibido");
assert(!ok(evaluarPasarAUsoLocal({ ...adaptadores, recibido: false }, { ...admin, cantidad: 1 })), "Packing recibido no sustituye la recepción del artículo");
assert(!ok(evaluarPasarAUsoLocal({ ...adaptadores, pago: "pago-en-curso" }, { ...admin, cantidad: 1 })), "Packing histórico no permite separar durante un pago");
assert(!ok(evaluarPasarAUsoLocal({ ...adaptadores, cantidadReservada: 5 }, { ...admin, cantidad: 1 })), "Packing histórico no libera unidades reservadas");
assert(!ok(evaluarPasarAUsoLocal(adaptadores, { ...admin, cantidad: 1, esAdministrador: false })), "Packing histórico no evita el permiso de Administrador");
assert(modo(evaluarPasarALaVenta({ ...adaptadores, usoLocal: true, estado: "Uso local" }, { ...admin, cantidad: 1 })) === "separar", "Un activo recibido con packing histórico también puede volver parcialmente a la venta");
assert(!ok(evaluarPasarALaVenta({ ...adaptadores, usoLocal: true, estadoPacking: "En tránsito" }, { ...admin, cantidad: 1 })), "La vuelta parcial a la venta conserva el bloqueo de un packing en tránsito");

const pcCaja: ArticuloParaMovimiento = { sku: "DES-1", usoLocal: true, recibido: true, estado: "Uso local", cantidad: 1, pago: "pagado" };
const sillas: ArticuloParaMovimiento = { sku: "OTR-1", usoLocal: true, recibido: true, estado: "Uso local", cantidad: 4, pago: "sin-pago" };

console.log("\n— Dar de baja —");
const baja = evaluarDarDeBaja(pcCaja, { ...admin, cantidad: 1, motivo: "se quemó la fuente" });
assert(baja.ok && baja.dadoDeBaja && baja.quedan === 0, "PC de la caja: queda Dado de baja con 0");
const bajaParcial = evaluarDarDeBaja(sillas, { ...admin, cantidad: 1, motivo: "se rompió una" });
assert(bajaParcial.ok && !bajaParcial.dadoDeBaja && bajaParcial.quedan === 3, "1 de 4 sillas: quedan 3 en uso");
// Punto 5 (8-oct): la mercadería que sale sin venderse también se da de baja.
const bajaCable = evaluarDarDeBaja(cables, { ...admin, cantidad: 2, motivo: "se dañaron sin arreglo" });
assert(bajaCable.ok && !bajaCable.dadoDeBaja && bajaCable.quedan === 3, "Mercadería: 2 de 5 cables dados de baja, quedan 3");
const bajaLaptop = evaluarDarDeBaja(laptop, { ...admin, cantidad: 1, motivo: "se regaló en un sorteo" });
assert(bajaLaptop.ok && bajaLaptop.dadoDeBaja, "Mercadería: la única unidad queda Dado de baja");
assert(!ok(evaluarDarDeBaja({ ...cables, cantidadReservada: 4 }, { ...admin, cantidad: 2, motivo: "se perdieron" })), "Mercadería: lo reservado para un cliente no se da de baja");
assert(ok(evaluarDarDeBaja({ ...cables, cantidadReservada: 4 }, { ...admin, cantidad: 1, motivo: "se perdió uno" })), "Mercadería: sí la unidad libre");
assert(!ok(evaluarDarDeBaja({ ...cables, recibido: false, estado: "En tránsito" }, { ...admin, cantidad: 1, motivo: "se perdió" })), "Mercadería en camino: novedad, no baja");
assert(!ok(evaluarDarDeBaja({ ...cables, estado: "Vendido", cantidad: 0 }, { ...admin, cantidad: 1, motivo: "se perdió" })), "Mercadería vendida: no se da de baja");
assert(ok(evaluarDarDeBaja({ ...pcCaja, pago: "falta-respaldo" }, { ...admin, cantidad: 1 })), "Punto 9: que falte el respaldo no impide dar de baja");
assert(!ok(evaluarDarDeBaja({ ...pcCaja, pago: "pago-en-curso" }, { ...admin, cantidad: 1 })), "Con un pago registrándose, primero se termina");
assert(!ok(evaluarDarDeBaja({ ...pcCaja, pago: "pago-en-curso" }, { ...admin, cantidad: 1 })), "Pago en curso: primero marcarlo pagado");
assert(!ok(evaluarDarDeBaja({ ...pcCaja, recibido: false, estado: "En tránsito" }, { ...admin, cantidad: 1 })), "En camino: se registra novedad, no baja");
assert(!ok(evaluarDarDeBaja({ ...pcCaja, estado: "Dado de baja", cantidad: 0 }, { ...admin, cantidad: 1 })), "No se da de baja dos veces");
assert(!ok(evaluarDarDeBaja(pcCaja, { ...admin, cantidad: 1, esAdministrador: false })), "Solo Administrador");

console.log("\n— Revertir baja —");
assert(evaluarRevertirBaja({ usoLocal: true, unidadesDadasDeBaja: 1 }, { cantidad: 1, esAdministrador: true, motivo: "fue un error" }).ok, "Baja por error: se revierte");
assert(!evaluarRevertirBaja({ usoLocal: true, unidadesDadasDeBaja: 1 }, { cantidad: 2, esAdministrador: true, motivo: "fue un error" }).ok, "No más de lo que se dio de baja");
assert(!evaluarRevertirBaja({ usoLocal: true, unidadesDadasDeBaja: 0 }, { cantidad: 1, esAdministrador: true, motivo: "fue un error" }).ok, "Sin bajas: nada que revertir");
assert(!evaluarRevertirBaja({ usoLocal: true, unidadesDadasDeBaja: 1 }, { cantidad: 1, esAdministrador: false, motivo: "fue un error" }).ok, "Solo Administrador");
assert(evaluarRevertirBaja({ usoLocal: false, unidadesDadasDeBaja: 2 }, { cantidad: 1, esAdministrador: true, motivo: "fue un error" }).ok, "Mercadería: también se revierte (punto 5)");

console.log("\n— Pasar a la venta —");
assert(modo(evaluarPasarALaVenta(pcCaja, { ...admin, cantidad: 1, motivo: "cambiamos la PC" })) === "todo", "PC vieja: el mismo artículo pasa a la venta");
assert(modo(evaluarPasarALaVenta(sillas, { ...admin, cantidad: 2, motivo: "sobran dos" })) === "separar", "2 de 4: se separan");
assert(!ok(evaluarPasarALaVenta(cables, { ...admin, cantidad: 1 })), "Mercadería: ya está a la venta");
const v = valoresComoMercaderia({ recibido: true, estado: "Uso local", categoria: "Desktop" });
assert(v.requiereInspeccion && v.estado === "En revisión" && v.reabrirInspeccion, "Desktop vuelve a pedir inspección: En revisión");
const v2 = valoresComoMercaderia({ recibido: true, estado: "Uso local", categoria: "Cable" });
assert(!v2.requiereInspeccion && v2.estado === "Disponible", "Un cable: Disponible directo");

console.log("\n— Etiquetas y pagos —");
assert(etiquetaComoActivo({ recibido: true, requiereInspeccion: false }) === "Uso local", "Activo en la tienda: Uso local");
assert(etiquetaComoActivo({ recibido: true, requiereInspeccion: true, inspeccionFirmada: false }) === "En revisión", "Activo con inspección pendiente: En revisión");
assert(etiquetaComoActivo({ recibido: false, estado: "En tránsito" }) === "En tránsito", "Activo en camino: sigue su camino");
assert(requierePagoParteSeparada("falta-respaldo") && !requierePagoParteSeparada("pagado") && !requierePagoParteSeparada("sin-pago"), "La parte separada solo pide respaldo si al original le faltaba");

if (fallos > 0) { console.error(`\n${fallos} assert(s) fallaron.`); process.exit(1); }
console.log("\n✅ activos.test.ts — todos los asserts pasaron");
