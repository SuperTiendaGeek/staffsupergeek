"use client";

// Fase 3a DeUna (maqueta 13, aprobada 2-dic-2026): en el cobro de un
// documento (factura y recibo de mostrador, venta adicional, reservas) el
// pago DeUna se ELIGE de un selector compacto en la misma fila. Escribir el
// número es la excepción (Staff/Admin; el servidor exige 12 dígitos).
// Solo pagos reales (los de QA no se usan en documentos).

import { useCallback, useEffect, useState } from "react";
import { QrCode, RefreshCw } from "lucide-react";
import { cuandoPago } from "@/lib/pagos-en-linea/bandeja";
import { usePantallaCliente } from "@/components/pantalla-cliente/usePantallaCliente";
import type { CobroEnPantalla } from "@/lib/pantalla-cliente/reglas";

/** Fase 4 (maqueta 14): «QR $X» = QR DeUna con el monto exacto (Mimo o recuadro aquí). */
export type QRDocumento = { monto: number; titulo: string; cliente?: string };
type CobroQR = { codigo: string; monto: number; qr: string; venceEn: string };
const horaCorta = (iso: string) => new Date(iso).toLocaleTimeString("es-EC", { hour: "2-digit", minute: "2-digit", hour12: false, timeZone: "America/Guayaquil" });

type Reciente = { codigo: string; monto: number; pagador: string; referencia: string; pagadoEn: string; ambiente: string };

const usd = (n: number) => `$${(Math.round(n * 100) / 100).toFixed(2)}`;

export function DeUnaEnCobro({ referencia, manual, onManual, onElegir, disabled = false, qr = null }: {
  referencia: string;
  manual: boolean;
  onManual: (manual: boolean) => void;
  onElegir: (pago: { referencia: string; monto: number } | null) => void;
  disabled?: boolean;
  /** Fase 4: con monto > 0 aparece «QR $X». */
  qr?: QRDocumento | null;
}) {
  const [lista, setLista] = useState<Reciente[] | null>(null);
  const [vuelta, setVuelta] = useState(0);
  const [sinPermiso, setSinPermiso] = useState(false);
  const { conectada, enviar } = usePantallaCliente();
  const [cobro, setCobro] = useState<CobroQR | null>(null);
  const [vencido, setVencido] = useState(false);
  const [pidiendo, setPidiendo] = useState(false);
  const [errorQR, setErrorQR] = useState("");
  const [recibido, setRecibido] = useState(false);

  const revisar = useCallback(async (c: CobroQR, consultar: boolean) => {
    try {
      const r = await fetch(`/api/pagos-recibidos/cobro-qr?codigo=${c.codigo}${consultar ? "&consultar=1" : ""}`, { cache: "no-store" });
      const j = (await r.json()) as { success: boolean; data?: { estado: string; referencia: string; monto: number } };
      if (!j.success || !j.data) return;
      if (j.data.estado === "pagado" && j.data.referencia) {
        setCobro(null); setVencido(false); setRecibido(true);
        onElegir({ referencia: j.data.referencia, monto: j.data.monto });
        setVuelta((n) => n + 1);
      } else if (j.data.estado === "vencido") setVencido(true);
      else if (j.data.estado === "revision") { setCobro(null); setErrorQR("El pago no coincide: revísalo en Pagos recibidos."); }
    } catch { /* sin conexión: se reintenta */ }
  }, [onElegir]);

  // Mientras espera el pago: se mira cada 3 s (el aviso de DeUna lo confirma).
  useEffect(() => {
    if (!cobro || vencido) return;
    const t = setInterval(() => void revisar(cobro, false), 3000);
    return () => clearInterval(t);
  }, [cobro, vencido, revisar]);

  async function pedirQR() {
    if (!qr || !(qr.monto > 0)) return;
    setPidiendo(true); setErrorQR(""); setRecibido(false);
    try {
      const r = await fetch("/api/pagos-recibidos/cobro-qr", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ monto: qr.monto, detalle: qr.titulo }) });
      const j = (await r.json()) as { success: boolean; data?: CobroQR; error?: string };
      if (!j.success || !j.data) { setErrorQR(j.error ?? "No se pudo pedir el QR."); return; }
      setCobro(j.data); setVencido(false);
      if (conectada) {
        const enPantalla: CobroEnPantalla = {
          origen: "documento", id: j.data.codigo, codigo: qr.titulo, cliente: qr.cliente ?? "", detalle: "",
          lineas: [{ descripcion: qr.titulo, monto: j.data.monto, nota: "" }],
          total: j.data.monto, pagado: 0, falta: j.data.monto, para: "Lo que falta", vasAPagar: j.data.monto, url: "",
          deuna: { qr: j.data.qr, codigo: j.data.codigo, venceEn: j.data.venceEn },
        };
        enviar({ tipo: "mostrar_cobro", cobro: enPantalla });
      }
    } catch { setErrorQR("Sin conexión."); }
    finally { setPidiendo(false); }
  }

  async function cancelarQR() {
    const c = cobro;
    setCobro(null); setVencido(false);
    if (conectada) enviar({ tipo: "reposo" });
    if (c) await fetch(`/api/pagos-recibidos/cobro-qr?codigo=${c.codigo}`, { method: "DELETE" }).catch(() => undefined);
  }

  useEffect(() => {
    if (manual) return;
    let vivo = true;
    fetch("/api/pagos-recibidos/deuna-recientes", { cache: "no-store" })
      .then(async (r) => {
        if (!vivo) return;
        if (r.status === 403) { setSinPermiso(true); return; }
        const j = (await r.json()) as { success: boolean; data?: Reciente[] };
        setLista(j.success && j.data ? j.data.filter((p) => p.ambiente !== "Prueba") : []);
      })
      .catch(() => { if (vivo) setLista([]); });
    return () => { vivo = false; };
  }, [vuelta, manual]);

  // El aviso de DeUna tarda segundos: se vuelve a mirar cada 10 s.
  useEffect(() => {
    if (sinPermiso || manual) return;
    const t = setInterval(() => setVuelta((n) => n + 1), 10_000);
    return () => clearInterval(t);
  }, [sinPermiso, manual]);

  if (sinPermiso) return <p className="text-[11px] text-[#F0C75E]">Los pagos DeUna los registra Staff o Administración.</p>;

  const link = "shrink-0 text-[11px] font-semibold text-[#8DB8FF] hover:underline disabled:opacity-50";

  // Esperando el pago del QR: una sola barra (más el QR aquí si no hay pantalla del cliente).
  if (cobro) {
    return (
      <div className="flex flex-col gap-2 animate-[sg-entrada_180ms_ease-out]">
        <div className={`flex items-center gap-2 rounded border px-2 py-1 text-xs ${vencido ? "border-[#F0C75E]/50 bg-[#F0C75E]/[0.06]" : "border-[#8DB8FF]/50 bg-[#8DB8FF]/[0.08]"}`}>
          {!vencido && <span className="h-2 w-2 shrink-0 animate-pulse rounded-full bg-[#8DB8FF] motion-reduce:animate-none" aria-hidden />}
          <span className="min-w-0 flex-1 truncate">
            {vencido ? "QR vencido" : <>Esperando pago · vence <b className="tabular-nums">{horaCorta(cobro.venceEn)}</b>{conectada ? " · en la pantalla del cliente" : ""}</>}
          </span>
          {vencido
            ? <button type="button" className={link} onClick={() => void pedirQR()}>Generar otro</button>
            : <button type="button" className={link} onClick={() => void revisar(cobro, true)}>Ya pagó</button>}
          <button type="button" className={`${link} text-[#B5B5AE]`} onClick={() => void cancelarQR()}>Cancelar</button>
        </div>
        {!conectada && !vencido && (
          <div className="flex items-center gap-3 rounded border border-[#3A3A36] bg-[#F0F0EC] p-2 text-[#151613]">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src={cobro.qr} alt="Código QR para pagar con DeUna" width={140} height={140} />
            <div className="flex flex-col gap-0.5"><b className="tabular-nums">${cobro.monto.toFixed(2)}</b><span className="text-[11px]">Escanéalo con DeUna</span></div>
          </div>
        )}
      </div>
    );
  }
  if (manual) {
    return (
      <div className="flex justify-end">
        <button type="button" disabled={disabled} onClick={() => onManual(false)} className={link}>Elegir de la lista</button>
      </div>
    );
  }
  const elegido = lista?.find((p) => p.referencia === referencia);
  return (
    <>
    {errorQR && <p className="text-[11px] text-[#FF7A70]">{errorQR}</p>}
    <div className={`flex items-center gap-2 ${recibido && elegido ? "animate-[sg-destello_800ms_ease-out]" : "animate-[sg-entrada_180ms_ease-out]"}`}>
      <select
        value={elegido ? referencia : ""}
        disabled={disabled}
        aria-label="Pago DeUna recibido"
        onChange={(e) => {
          const p = lista?.find((x) => x.referencia === e.target.value);
          onElegir(p ? { referencia: p.referencia, monto: p.monto } : null);
        }}
        className={`min-w-0 flex-1 rounded bg-[#252622] border px-2 py-1 text-xs text-[#F5F5F5] ${elegido ? "border-[#56E3A4]/60" : "border-[#F0C75E]/50"}`}
      >
        <option value="">{lista === null ? "Buscando pagos DeUna…" : lista.length ? "Elegir pago DeUna…" : "Sin pagos DeUna recientes"}</option>
        {lista?.map((p) => (
          <option key={p.codigo} value={p.referencia}>
            {`${p.pagador || "Cliente DeUna"} · ${cuandoPago(p.pagadoEn)} · ${usd(p.monto)} · ···${p.referencia.slice(-4)}`}
          </option>
        ))}
      </select>
      <button type="button" aria-label="Actualizar pagos DeUna" disabled={disabled} onClick={() => setVuelta((n) => n + 1)} className="text-[#B5B5AE] hover:text-[#F5F5F5]"><RefreshCw size={12} /></button>
      {qr && qr.monto > 0 && !elegido && (
        <button type="button" disabled={disabled || pidiendo} onClick={() => void pedirQR()} aria-label={`Mostrar QR de DeUna por $${qr.monto.toFixed(2)}`}
          className="inline-flex shrink-0 items-center gap-1 rounded border border-[#D7FF4F]/70 bg-[#D7FF4F]/10 px-2 py-1 text-[11px] font-bold text-[#D7FF4F] disabled:opacity-50">
          <QrCode size={12} aria-hidden />{pidiendo ? "…" : `QR $${qr.monto.toFixed(2)}`}
        </button>
      )}
      <button type="button" disabled={disabled} onClick={() => onManual(true)} className={link} title="Solo si DeUna tarda y el cliente muestra el pago">Escribir n.º</button>
    </div>
    </>
  );
}
