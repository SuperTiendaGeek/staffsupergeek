"use client";

// Fase 4 (maquetas 14 y 14b, aprobadas 3-dic-2026): lo común del «QR $X» de
// DeUna — en documentos (DeUnaEnCobro) y en «Registrar pago» de órdenes y
// operaciones (ElegirPagoDeUna). Pide el QR, lo manda a la pantalla del
// cliente (o lo muestra aquí sin ella), mira cada 3 s si ya pagó, «Ya pagó»
// pregunta a DeUna en el momento, «Cancelar» lo quita.

import { useCallback, useEffect, useState } from "react";
import { usePantallaCliente } from "@/components/pantalla-cliente/usePantallaCliente";
import type { CobroEnPantalla } from "@/lib/pantalla-cliente/reglas";

export type CobroQR = { codigo: string; monto: number; qr: string; venceEn: string };
export type PagoQR = { referencia: string; monto: number };

const horaCorta = (iso: string) => new Date(iso).toLocaleTimeString("es-EC", { hour: "2-digit", minute: "2-digit", hour12: false, timeZone: "America/Guayaquil" });

export function useCobroQR(onPagado: (p: PagoQR) => void) {
  const { conectada, enviar } = usePantallaCliente();
  const [cobro, setCobro] = useState<CobroQR | null>(null);
  const [vencido, setVencido] = useState(false);
  const [pidiendo, setPidiendo] = useState(false);
  const [error, setError] = useState("");

  const revisar = useCallback(async (c: CobroQR, consultar: boolean) => {
    try {
      const r = await fetch(`/api/pagos-recibidos/cobro-qr?codigo=${c.codigo}${consultar ? "&consultar=1" : ""}`, { cache: "no-store" });
      const j = (await r.json()) as { success: boolean; data?: { estado: string; referencia: string; monto: number } };
      if (!j.success || !j.data) return;
      if (j.data.estado === "pagado") { setCobro(null); setVencido(false); onPagado({ referencia: j.data.referencia, monto: j.data.monto }); }
      else if (j.data.estado === "vencido") setVencido(true);
      else if (j.data.estado === "revision") { setCobro(null); setError("El pago no coincide: revísalo en Pagos recibidos."); }
    } catch { /* sin conexión: se reintenta */ }
  }, [onPagado]);

  useEffect(() => {
    if (!cobro || vencido) return;
    const t = setInterval(() => void revisar(cobro, false), 3000);
    return () => clearInterval(t);
  }, [cobro, vencido, revisar]);

  /** pedir() trae el QR; pantalla(c) arma lo que ve el cliente (null = no se manda). */
  const abrir = useCallback(async (pedir: () => Promise<CobroQR>, pantalla: (c: CobroQR) => CobroEnPantalla | null) => {
    setPidiendo(true); setError("");
    try {
      const c = await pedir();
      setCobro(c); setVencido(false);
      const enPantalla = pantalla(c);
      if (conectada && enPantalla) enviar({ tipo: "mostrar_cobro", cobro: enPantalla });
    } catch (e) { setError(e instanceof Error ? e.message : "No se pudo pedir el QR."); }
    finally { setPidiendo(false); }
  }, [conectada, enviar]);

  const cancelar = useCallback(async () => {
    const c = cobro;
    setCobro(null); setVencido(false);
    if (conectada) enviar({ tipo: "reposo" });
    if (c) await fetch(`/api/pagos-recibidos/cobro-qr?codigo=${c.codigo}`, { method: "DELETE" }).catch(() => undefined);
  }, [cobro, conectada, enviar]);

  return { conectada, cobro, vencido, pidiendo, error, abrir, cancelar, revisar };
}

/** Barra «Esperando pago · vence hh:mm» (+ el QR aquí si no hay pantalla del cliente). */
export function EsperandoQR({ q, onOtro }: { q: ReturnType<typeof useCobroQR>; onOtro: () => void }) {
  const link = "shrink-0 text-[11px] font-semibold text-[#8DB8FF] hover:underline";
  if (!q.cobro) return null;
  const c = q.cobro;
  return (
    <div className="flex flex-col gap-2 animate-[sg-entrada_180ms_ease-out]">
      <div className={`flex items-center gap-2 rounded border px-2 py-1 text-xs ${q.vencido ? "border-[#F0C75E]/50 bg-[#F0C75E]/[0.06]" : "border-[#8DB8FF]/50 bg-[#8DB8FF]/[0.08]"}`}>
        {!q.vencido && <span className="h-2 w-2 shrink-0 animate-pulse rounded-full bg-[#8DB8FF] motion-reduce:animate-none" aria-hidden />}
        <span className="min-w-0 flex-1 truncate">
          {q.vencido ? "QR vencido" : <>Esperando pago de <b className="tabular-nums">${c.monto.toFixed(2)}</b> · vence <b className="tabular-nums">{horaCorta(c.venceEn)}</b>{q.conectada ? " · en la pantalla del cliente" : ""}</>}
        </span>
        {q.vencido
          ? <button type="button" className={link} onClick={onOtro}>Generar otro</button>
          : <button type="button" className={link} onClick={() => void q.revisar(c, true)}>Ya pagó</button>}
        <button type="button" className={`${link} text-[#B5B5AE]`} onClick={() => void q.cancelar()}>Cancelar</button>
      </div>
      {!q.conectada && !q.vencido && (
        <div className="flex items-center gap-3 rounded border border-[#3A3A36] bg-[#F0F0EC] p-2 text-[#151613]">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src={c.qr} alt="Código QR para pagar con DeUna" width={140} height={140} />
          <div className="flex flex-col gap-0.5"><b className="tabular-nums">${c.monto.toFixed(2)}</b><span className="text-[11px]">Escanéalo con DeUna</span></div>
        </div>
      )}
    </div>
  );
}
