/**
 * Test de REGRESIÓN — fallo de la primera prueba real de DeUna QA (1-dic-2026,
 * OR000586, PL-000014): el aviso consultaba dos veces, la segunda daba 429, el
 * error se callaba y respondía "procesado" con 0 abonos.
 * Ejecutar: npm test pagos-en-linea
 */
import { flujoAviso, type DepsAviso } from "../aviso-flujo";
import { ReintentarLuego, evaluarInfo, leerInfo, segundosEspera, type InfoDeUna } from "../deuna-reglas";
import { registrarUnaVez, type AlmacenReservas, type Reserva } from "../una-vez";
import type { EstadoPago } from "../reglas";

let fallos = 0;
function assert(cond: boolean, msg: string): void {
  if (!cond) { fallos++; console.error("✗", msg); } else { console.log("✓", msg); }
}
const pausa = (ms: number) => new Promise((r) => setTimeout(r, ms));

const ID = "2504a67e-0000-4000-8000-000000000014";
const APROBADO: InfoDeUna = leerInfo({
  status: "APPROVED", internalTransactionReference: "PL-000014", amount: 10, transactionId: ID, transferNumber: "0101000014",
  date: "12/1/2026, 10:06:20 AM", branchId: "x", posId: "4538981", currency: "USD", ordererName: "PRUEBA DEUNA", ordererIdentification: "1700000000",
});

/** Simulación del motor: intento en memoria + validaciones reales + reserva "una sola vez" + tabla de abonos. */
function motorFalso(opciones: { ocupado?: boolean; cajas?: string[] } = {}) {
  const intento = { codigo: "PL-000014", monto: 10, idTransaccion: ID, estado: "Abierto" as EstadoPago };
  const abonos: string[] = [];
  const datos = new Map<string, { valor: Reserva; etag: string }>();
  let n = 0;
  const almacen: AlmacenReservas = {
    async crear(c, v) { await pausa(Math.random() * 5); if (datos.has(c)) return { estado: "existe" }; const etag = `e${++n}`; datos.set(c, { valor: v, etag }); return { estado: "creada", etag }; },
    async leer(c) { await pausa(Math.random() * 5); const d = datos.get(c); return d ? { valor: { ...d.valor }, etag: d.etag } : null; },
    async reemplazar(c, v, etag) { await pausa(Math.random() * 5); const d = datos.get(c); if (!d || d.etag !== etag) return { estado: "cambio" }; const e = `e${++n}`; datos.set(c, { valor: v, etag: e }); return { estado: "ok", etag: e }; },
  };
  async function aplicarConInfo(_codigo: string, info: InfoDeUna): Promise<EstadoPago> {
    if (intento.estado === "Aplicado" || intento.estado === "En revisión") return intento.estado;
    const ev = evaluarInfo(intento, info, opciones.cajas ?? ["4538981", "4538982"]);
    if (ev.tipo !== "aprobado") { intento.estado = "En revisión"; return intento.estado; }
    intento.estado = "Aprobado";
    if (opciones.ocupado) return intento.estado; // otro proceso tiene la reserva
    const r = await registrarUnaVez({
      clave: "deuna-qa/huella", codigo: intento.codigo, almacen,
      buscarAbono: async () => abonos[0] ?? null,
      crearAbono: async () => { await pausa(10); abonos.push(`abono${abonos.length + 1}`); return abonos[abonos.length - 1]; },
    });
    if (r.tipo === "registrado") intento.estado = "Aplicado";
    return intento.estado;
  }
  return { intento, abonos, aplicarConInfo };
}

/** DeUna QA simulada: la PRIMERA consulta responde; las siguientes, 429 (lo que pasó el 1-dic). */
function deunaQueLimita(info: InfoDeUna = APROBADO) {
  let llamadas = 0;
  return {
    get llamadas() { return llamadas; },
    consultar: async (): Promise<InfoDeUna> => {
      llamadas++;
      if (llamadas > 1) throw new ReintentarLuego("DeUna respondió HTTP 429", 30);
      return info;
    },
  };
}

function deps(motor: ReturnType<typeof motorFalso>, consultar: DepsAviso["consultar"], ambienteIntento: "Prueba" | "Producción" = "Prueba"): DepsAviso {
  return {
    ambiente: "Prueba",
    consultar,
    buscarIntento: async () => ({ codigo: "PL-000014", pasarela: "DeUna", ambiente: ambienteIntento, conDestino: true }),
    aplicarConInfo: motor.aplicarConInfo,
    aprobarSinDestino: async () => "Por asignar",
    registrarSinReferencia: async () => "por_asignar",
  };
}
const aviso = { idTransaccion: ID, referencia: "PL-000014" };

(async () => {
  // ─── El caso exacto del 1-dic ───
  {
    const m = motorFalso();
    const d = deunaQueLimita();
    const r = await flujoAviso(aviso, deps(m, d.consultar));
    assert(d.llamadas === 1, "el aviso consulta a DeUna UNA sola vez (antes: dos → 429)");
    assert(r === "procesado" && m.abonos.length === 1 && m.intento.estado === "Aplicado", "con esa única respuesta se registra el abono: 1 abono, Aplicado");
  }

  // ─── Falla temporal: nunca "procesado" falso ───
  {
    const m = motorFalso();
    const r = await flujoAviso(aviso, deps(m, async () => { throw new ReintentarLuego("429", 45); })).catch((e) => e);
    assert(r instanceof ReintentarLuego && r.segundos === 45 && m.abonos.length === 0, "si DeUna responde 429 al aviso → 'reintentar' (503 con Retry-After), sin abono");
  }
  {
    const m = motorFalso({ ocupado: true });
    const r = await flujoAviso(aviso, deps(m, async () => APROBADO)).catch((e) => e);
    assert(r instanceof ReintentarLuego && m.intento.estado === "Aprobado", "si el abono quedó a medias (otro proceso lo registra) → 'reintentar', no 'procesado'");
  }
  {
    const m = motorFalso();
    const pend = leerInfo({ status: "PENDING", transactionId: ID });
    const r = await flujoAviso(aviso, deps(m, async () => pend)).catch((e) => e);
    assert(r instanceof ReintentarLuego && m.abonos.length === 0, "pago aún PENDING → 'reintentar', sin abono");
  }

  // ─── Repetir el aviso: exactamente un abono ───
  {
    const m = motorFalso();
    const rs = [];
    for (let k = 0; k < 3; k++) rs.push(await flujoAviso(aviso, deps(m, async () => APROBADO)));
    assert(rs.every((x) => x === "procesado") && m.abonos.length === 1, "el mismo aviso 3 veces seguidas → 1 abono");
  }
  {
    const m = motorFalso();
    await Promise.all([
      ...Array.from({ length: 5 }, () => flujoAviso(aviso, deps(m, async () => APROBADO)).catch(() => "reintentar")),
      // la página del cliente (o la revisión automática) aplicando a la vez:
      m.aplicarConInfo("PL-000014", APROBADO), m.aplicarConInfo("PL-000014", APROBADO),
    ]);
    assert(m.abonos.length === 1, "5 avisos simultáneos + la página a la vez → 1 abono");
  }
  {
    // 1-dic paso a paso: el 1.er aviso falla (429), DeUna reintenta y ya funciona → 1 abono.
    const m = motorFalso();
    const r1 = await flujoAviso(aviso, deps(m, async () => { throw new ReintentarLuego("429", 30); })).catch((e) => e);
    const r2 = await flujoAviso(aviso, deps(m, async () => APROBADO));
    const r3 = await flujoAviso(aviso, deps(m, async () => APROBADO));
    assert(r1 instanceof ReintentarLuego && r2 === "procesado" && r3 === "procesado" && m.abonos.length === 1, "falla → reintento OK → aviso repetido: 1 abono en total");
  }

  // ─── Las validaciones se mantienen al reutilizar la respuesta ───
  {
    const m = motorFalso({ cajas: ["399118"] });
    const r = await flujoAviso(aviso, deps(m, async () => APROBADO));
    assert(r === "procesado" && m.intento.estado === "En revisión" && m.abonos.length === 0, "caja que no es nuestra → En revisión, 0 abonos (no se afloja nada)");
  }
  {
    const m = motorFalso();
    const r = await flujoAviso(aviso, deps(m, async () => ({ ...APROBADO, amount: 1 })));
    assert(r === "procesado" && m.intento.estado === "En revisión" && m.abonos.length === 0, "monto distinto → En revisión, 0 abonos");
  }
  {
    const m = motorFalso();
    const r = await flujoAviso(aviso, deps(m, async () => APROBADO, "Producción"));
    assert(r === "ignorado" && m.abonos.length === 0, "aviso de QA para un cobro de producción → ignorado (aislamiento)");
  }
  {
    const m = motorFalso();
    const r = await flujoAviso(aviso, deps(m, async () => ({ ...APROBADO, status: "REVERSED" })));
    assert(r === "ignorado" && m.abonos.length === 0, "pago devuelto → ignorado, sin abono");
  }

  // ─── Fase 4: cobro DeUna de un documento (sin orden ni pedido) ───
  {
    const m = motorFalso();
    let aprobado = "";
    const d = deps(m, async () => APROBADO);
    d.buscarIntento = async () => ({ codigo: "PL-000030", pasarela: "DeUna", ambiente: "Prueba", conDestino: false });
    d.aprobarSinDestino = async (codigo) => { aprobado = codigo; return "Por asignar"; };
    const r = await flujoAviso(aviso, d);
    assert(r === "procesado" && aprobado === "PL-000030" && m.abonos.length === 0, "QR de un documento pagado → queda «Por asignar» para ese documento (sin abono)");
    d.aprobarSinDestino = async () => "Abierto";
    const r2 = await flujoAviso(aviso, d).catch((e) => e);
    assert(r2 instanceof ReintentarLuego, "QR de un documento que no se pudo aprobar → reintentar");
  }

  // ─── Retry-After ───
  const ahora = new Date("2026-12-01T15:06:27Z");
  assert(segundosEspera("45") === 45, "Retry-After: 45 → 45 s");
  assert(segundosEspera(null) === 30 && segundosEspera("") === 30 && segundosEspera("raro") === 30, "sin Retry-After (o ilegible) → 30 s");
  assert(segundosEspera("0") === 5 && segundosEspera("1") === 5, "nunca menos de 5 s (evita reintentos rápidos)");
  assert(segundosEspera("99999") === 300, "nunca más de 5 min");
  assert(segundosEspera(new Date(ahora.getTime() + 60_000).toUTCString(), ahora) === 60, "Retry-After como fecha HTTP → 60 s");

  if (fallos) { console.error(`\n${fallos} fallo(s)`); process.exit(1); }
  console.log("\nTodo bien.");
})();
