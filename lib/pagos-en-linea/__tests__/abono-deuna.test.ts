/** Fase 2 DeUna — un pago DeUna = un solo abono también al registrarlo a mano. Ejecutar: npm test pagos-en-linea */
import { decidirAbonoDeUna, decidirPagoDeUnaEnDocumento, numeroRepetido, montoFijoDeUna, accionAnulacionDeUna, cobrosConSobranteDeUna, esNumeroDeUna, normalizarNumeroDeUna, puedeRegistrarDeUna, type PagoRecibidoDeUna } from "../abono-deuna";
import { registrarUnaVez, type AlmacenReservas, type Reserva } from "../una-vez";

let fallos = 0;
function assert(cond: boolean, msg: string): void { if (!cond) { fallos++; console.error("✗", msg); } else console.log("✓", msg); }

const N = "294413539315";
const libre: PagoRecibidoDeUna = { codigo: "PL-000020", estado: "Por asignar", monto: 20, ambiente: "Producción", cuenta: "" };
const base = { rol: "Staff", numero: N, monto: 20, esPrueba: false, pagos: [libre], abonos: [] };
const pausa = (ms: number) => new Promise((r) => setTimeout(r, ms));

(async () => {
  // Quién
  assert(puedeRegistrarDeUna("Staff") && puedeRegistrarDeUna("Administrador"), "Staff y Administradores registran DeUna");
  const tec = decidirAbonoDeUna({ ...base, rol: "Técnico" });
  assert(!tec.ok && tec.status === 403, "un técnico no registra pagos DeUna (403)");
  assert(!decidirAbonoDeUna({ ...base, rol: undefined }).ok, "sin rol → no");

  // Número
  assert(normalizarNumeroDeUna(" 2944 1353 9315 ") === N && esNumeroDeUna("2944 1353 9315"), "el número se limpia de espacios");
  for (const malo of ["48671223", "2747238", "29441353931X", "2944135393150", ""]) {
    const r = decidirAbonoDeUna({ ...base, numero: malo });
    assert(!r.ok && r.status === 400, `número "${malo}" → rechazado (debe tener 12 dígitos)`);
  }

  // Pago elegido de la lista
  const ok = decidirAbonoDeUna(base);
  assert(ok.ok && ok.tomar?.codigo === "PL-000020" && ok.ambiente === "Producción", "pago por asignar con el mismo monto → se toma ese pago");
  const otroMonto = decidirAbonoDeUna({ ...base, monto: 18 });
  assert(!otroMonto.ok && otroMonto.status === 409 && otroMonto.error.includes("$20.00"), "monto distinto al pago DeUna → rechazado (el monto es fijo)");
  assert(decidirAbonoDeUna({ ...base, monto: 20.004 }).ok, "diferencia de redondeo (< 1 centavo) → se acepta");

  // Nunca dos veces
  const repetido = decidirAbonoDeUna({ ...base, abonos: [{ idAbono: 385 }] });
  assert(!repetido.ok && repetido.status === 409 && repetido.error.includes("ABO-000385"), "ya hay un abono con ese número → rechazado, dice cuál");
  const deOtro = decidirAbonoDeUna({ ...base, pagos: [{ ...libre, estado: "Aplicado", cuenta: "OR000593" }] });
  assert(!deOtro.ok && deOtro.status === 409 && deOtro.error.includes("OR000593"), "pago que ya es de otra cuenta → rechazado, dice cuál");
  const descartado = decidirAbonoDeUna({ ...base, pagos: [{ ...libre, estado: "No corresponde" }] });
  assert(!descartado.ok && descartado.error.includes("No corresponde"), "pago marcado «No corresponde» → lo revisa un Administrador");

  // El aviso aún no llegó (DeUna tarda): Staff escribe el número a mano
  const sinAviso = decidirAbonoDeUna({ ...base, pagos: [] });
  assert(sinAviso.ok && sinAviso.tomar === null, "aviso aún no llegó → se registra (el aviso lo reconocerá al llegar)");

  // Pruebas vs real
  const qa = { ...libre, ambiente: "Prueba" as const };
  assert(!decidirAbonoDeUna({ ...base, pagos: [qa] }).ok, "pago de QA en una cuenta real → rechazado");
  assert(!decidirAbonoDeUna({ ...base, esPrueba: true }).ok, "pago real en una cuenta «Es prueba» → rechazado");
  const qaOk = decidirAbonoDeUna({ ...base, esPrueba: true, pagos: [qa] });
  assert(qaOk.ok && qaOk.ambiente === "Prueba", "pago de QA en cuenta «Es prueba» → se toma (ambiente Prueba)");

  // Dos pantallas eligen el MISMO pago a la vez: la reserva deja registrar uno solo.
  const datos = new Map<string, { valor: Reserva; etag: string }>(); let n = 0;
  const almacen: AlmacenReservas = {
    async crear(c, v) { await pausa(Math.random() * 5); if (datos.has(c)) return { estado: "existe" }; const etag = `e${++n}`; datos.set(c, { valor: v, etag }); return { estado: "creada", etag }; },
    async leer(c) { await pausa(Math.random() * 5); const d = datos.get(c); return d ? { valor: { ...d.valor }, etag: d.etag } : null; },
    async reemplazar(c, v, etag) { await pausa(Math.random() * 5); const d = datos.get(c); if (!d || d.etag !== etag) return { estado: "cambio" }; const e = `e${++n}`; datos.set(c, { valor: v, etag: e }); return { estado: "ok", etag: e }; },
  };
  const abonos: string[] = [];
  const pantalla = (cuenta: string) => registrarUnaVez({
    clave: "deuna-prod/huella", codigo: `manual-${cuenta}`, almacen,
    buscarAbono: async () => abonos[0] ?? null,
    crearAbono: async () => { await pausa(10); abonos.push(cuenta); return `abono-${cuenta}`; },
  });
  const rs = await Promise.all([pantalla("OR000600"), pantalla("OR000601"), pantalla("OP-2026-000200")]);
  const nuevos = rs.filter((r) => r.tipo === "registrado" && r.nuevo).length;
  assert(abonos.length === 1 && nuevos === 1, "3 pantallas eligen el mismo pago a la vez → 1 solo abono; las otras reciben «ya registrado»/«ocupado»");

  // ─── Fase 3: documentos (factura, recibo, venta adicional, reserva) ───
  const doc = { rol: "Staff", numero: N, monto: 20, pagos: [libre], abonos: [], documento: null };
  const d1 = decidirPagoDeUnaEnDocumento(doc);
  assert(d1.ok && d1.tomar?.codigo === "PL-000020", "documento: pago por asignar con el mismo monto → se toma");
  const d2 = decidirPagoDeUnaEnDocumento({ ...doc, documento: "Factura 001-002-000000680" });
  assert(!d2.ok && d2.status === 409 && d2.error.includes("Factura 001-002-000000680"), "documento: pago ya usado en otra factura → rechazado, dice cuál");
  const d3 = decidirPagoDeUnaEnDocumento({ ...doc, monto: 18 });
  assert(!d3.ok && d3.error.includes("sobrante"), "documento: el pago es mayor que lo cobrado → rechazado (saldo a favor llega en 3b)");
  const d4 = decidirPagoDeUnaEnDocumento({ ...doc, monto: 25 });
  assert(!d4.ok && d4.error.includes("el resto con otro método"), "documento: el pago es menor → cobra ese monto y el resto con otro método");
  assert(!decidirPagoDeUnaEnDocumento({ ...doc, abonos: [{ idAbono: 387 }] }).ok, "documento: pago ya registrado como abono → rechazado");
  assert(!decidirPagoDeUnaEnDocumento({ ...doc, rol: "Técnico" }).ok, "documento: técnico → no");
  assert(!decidirPagoDeUnaEnDocumento({ ...doc, pagos: [{ ...libre, ambiente: "Prueba" }] }).ok, "documento: pago de QA → no se usa en documentos reales");
  assert(decidirPagoDeUnaEnDocumento({ ...doc, pagos: [] }).ok, "documento: aviso aún no llegó (Staff escribe el número) → se acepta");
  assert(numeroRepetido([{ numero: N, monto: 1 }, { numero: "2944 1353 9315", monto: 2 }]) === N && numeroRepetido([{ numero: N, monto: 1 }]) === null, "el mismo pago dos veces en un documento → detectado");

  // Corrección 2-dic: el cobro de un solo método "sigue al total" salvo un pago DeUna elegido.
  assert(montoFijoDeUna({ metodoPago: "DeUna", referencia: N }), "pago DeUna elegido → su monto es fijo (no sigue al total de la venta)");
  assert(!montoFijoDeUna({ metodoPago: "DeUna", referencia: N, deunaManual: true }), "DeUna escrito a mano → el monto se puede ajustar");
  assert(!montoFijoDeUna({ metodoPago: "DeUna", referencia: "" }) && !montoFijoDeUna({ metodoPago: "Efectivo", referencia: "x" }), "sin pago elegido u otro método → sigue al total como siempre");

  // Fase 3b: anular un documento cobrado con DeUna.
  assert(accionAnulacionDeUna({ metodo: "DeUna", transaccionId: N, estado: "Pendiente" }) === "liberar", "anular: pago DeUna sin acreditar → vuelve a «Por asignar» y su ingreso se anula");
  assert(accionAnulacionDeUna({ metodo: "DeUna", transaccionId: N, estado: "Acreditado" }) === "revision", "anular: pago DeUna ya acreditado → reverso de siempre y «En revisión»");
  assert(accionAnulacionDeUna({ metodo: "Efectivo", transaccionId: "", estado: "Confirmado" }) === "ignorar" && accionAnulacionDeUna({ metodo: "DeUna", transaccionId: "48671223", estado: "Pendiente" }) === "ignorar", "anular: otro método o número antiguo → reverso de siempre");

  // Fase 3b-3: sobrante de un pago DeUna → saldo a favor (factura y recibo de mostrador).
  {
    const deuna50 = { metodoPago: "DeUna", total: 50, referencia: N };
    const a = cobrosConSobranteDeUna([deuna50], 48, true);
    assert(!a.error && a.sobrante?.monto === 2 && a.sobrante.numero === N && a.pagos[0].total === 48, "venta $48, pagó $50 por DeUna → documento cobra $48 y $2 a saldo a favor");
    const b = cobrosConSobranteDeUna([deuna50], 48, false);
    assert(!!b.error && b.error.includes("cédula") && !b.sobrante, "Consumidor Final → no se emite: elige el cliente con cédula");
    const c = cobrosConSobranteDeUna([{ metodoPago: "Efectivo", total: 20, referencia: "" }, deuna50], 60, true);
    assert(!c.error && c.sobrante?.monto === 10 && c.pagos[1].total === 40 && c.pagos[0].total === 20, "efectivo $20 + DeUna $50 para $60 → DeUna $40 y $10 a saldo a favor");
    const d = cobrosConSobranteDeUna([{ metodoPago: "Efectivo", total: 60, referencia: "" }], 48, true);
    assert(!d.sobrante && !d.error && d.pagos[0].total === 60, "sobra efectivo → no es DeUna: lo rechaza el cuadre de siempre");
    const e = cobrosConSobranteDeUna([deuna50], 50, true);
    assert(!e.sobrante && !e.error, "sin sobrante → nada cambia");
    const f = cobrosConSobranteDeUna([{ metodoPago: "Efectivo", total: 48, referencia: "" }, { metodoPago: "DeUna", total: 5, referencia: N }], 48, true);
    assert(f.pagos.length === 1 && f.sobrante?.monto === 5, "todo el pago DeUna sobra → la línea DeUna sale del documento y los $5 van a saldo a favor");
  }

  if (fallos) { console.error(`\n${fallos} fallo(s)`); process.exit(1); }
  console.log("\nTodo bien.");
})();
