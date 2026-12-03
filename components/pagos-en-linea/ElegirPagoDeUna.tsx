"use client";

// Maqueta 12b (aprobada 18-nov-2026): en "Registrar pago" con DeUna, el
// empleado ELIGE el pago que ya llegó (DeUna nos avisa de cada pago) en vez de
// escribir el número a mano: el N.º de transferencia y el monto se llenan
// solos. Así el mismo pago no entra dos veces ni queda colgado en la bandeja
// (la bandeja lo reconoce por el N.º de transferencia y lo enlaza sola).

import { useCallback, useEffect, useState } from "react";
import { Loader2, QrCode, RefreshCw } from "lucide-react";
import { EsperandoQR, useCobroQR, type CobroQR } from "@/components/pagos-en-linea/CobroQR";
import type { CobroEnPantalla } from "@/lib/pantalla-cliente/reglas";
import { cuandoPago } from "@/lib/pagos-en-linea/bandeja";

type Reciente = { codigo: string; monto: number; pagador: string; cedula: string; referencia: string; pagadoEn: string };

const usd = (n: number) => `$${(Math.round(n * 100) / 100).toFixed(2)}`;

// Fase 2 (dueño, 2-dic-2026): el pago se ELIGE de la lista y su monto queda
// fijo. Escribir el número a mano es la excepción (DeUna tarda y el cliente
// muestra el pago): solo Staff y Administradores, 12 dígitos. Los técnicos no
// registran pagos DeUna. El servidor lo vuelve a validar (abono-deuna.ts).
/** Fase 4b: la cuenta del abono (para el «QR $X» que se registra solo). */
export type CuentaQR = { origen: "orden" | "pedido"; id: string };
type DatosPantalla = { codigo: string; cliente: string; detalle: string; lineas: CobroEnPantalla["lineas"]; total: number; pagado: number; falta: number };

export function ElegirPagoDeUna({ referencia, onElegir, manual, onManual, cuenta, montoQR, onPagadoQR }: {
  /** N.º de transacción escrito en el formulario (para marcar el elegido). */
  referencia: string;
  onElegir: (pago: { referencia: string; monto: number }) => void;
  /** ¿El empleado está escribiendo el número a mano? */
  manual: boolean;
  onManual: (manual: boolean) => void;
  /** Fase 4b (dueño, 3-dic): «QR $X» por el monto del abono; al pagar, el abono se registra solo. */
  cuenta?: CuentaQR | null;
  montoQR?: number;
  onPagadoQR?: (monto: number) => void;
}) {
  const [lista, setLista] = useState<Reciente[] | null>(null);
  const [error, setError] = useState("");
  const [vuelta, setVuelta] = useState(0);
  // Técnicos no usan la bandeja ni registran pagos DeUna (fase 2).
  const [sinPermiso, setSinPermiso] = useState(false);
  const alPagar = useCallback((p: { monto: number }) => onPagadoQR?.(p.monto), [onPagadoQR]);
  const q = useCobroQR(alPagar);
  const usdQR = (n: number) => `$${(Math.round(n * 100) / 100).toFixed(2)}`;
  const puedeQR = !!cuenta && !!montoQR && montoQR > 0;

  function pedirQR() {
    if (!cuenta || !montoQR) return;
    let datos: DatosPantalla | null = null;
    void q.abrir(
      async () => {
        const g = await fetch(`/api/pantalla-cliente/cobro?origen=${cuenta.origen}&id=${cuenta.id}`, { cache: "no-store" }).then((r) => r.json()).catch(() => null) as { success?: boolean; data?: DatosPantalla } | null;
        datos = g?.success && g.data ? g.data : null;
        const r = await fetch("/api/pantalla-cliente/cobro", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ origen: cuenta.origen, id: cuenta.id, para: "Lo que falta", monto: Math.round(montoQR * 100) / 100 }) });
        const j = (await r.json()) as { success: boolean; data?: CobroQR; error?: string };
        if (!j.success || !j.data) throw new Error(j.error ?? "No se pudo pedir el QR.");
        return j.data;
      },
      (c) => datos ? {
        origen: cuenta.origen, id: cuenta.id, codigo: datos.codigo, cliente: datos.cliente, detalle: datos.detalle, lineas: datos.lineas,
        total: datos.total, pagado: datos.pagado, falta: datos.falta, para: "Lo que falta", vasAPagar: c.monto, url: "",
        deuna: { qr: c.qr, codigo: c.codigo, venceEn: c.venceEn },
      } : null,
    );
  }

  useEffect(() => {
    let vivo = true;
    (async () => {
      try {
        const r = await fetch("/api/pagos-recibidos/deuna-recientes", { cache: "no-store" });
        const j = (await r.json()) as { success: boolean; data?: Reciente[]; error?: string };
        if (!vivo) return;
        if (r.status === 403) { setSinPermiso(true); return; }
        if (j.success && j.data) { setLista(j.data); setError(""); } else { setLista([]); setError(j.error ?? ""); }
      } catch { if (vivo) { setLista([]); setError("Sin conexión."); } }
    })();
    return () => { vivo = false; };
  }, [vuelta]);

  // Mientras espera, se vuelve a consultar cada 10 s (el aviso de DeUna tarda segundos).
  useEffect(() => {
    if (sinPermiso || manual) return;
    const t = setInterval(() => setVuelta((n) => n + 1), 10_000);
    return () => clearInterval(t);
  }, [sinPermiso, manual]);

  if (sinPermiso) {
    return (
      <p className="rounded-lg border border-[#3A3A36] bg-[#171814] p-2.5 text-[11px] text-[#F0C75E]">
        Los pagos DeUna los registra el personal de Staff o Administración.
      </p>
    );
  }

  if (manual) {
    return (
      <div className="space-y-1.5 rounded-lg border border-[#3A3A36] bg-[#171814] p-2.5">
        <div className="flex items-center gap-2">
          <span className="inline-flex h-[20px] items-center rounded-full bg-[#8DB8FF]/[0.13] px-2 text-[11px] font-semibold text-[#8DB8FF]">DeUna</span>
          <b className="text-xs text-[#F0F0EC]">Número escrito a mano</b>
          <button type="button" onClick={() => onManual(false)} className="ml-auto text-[11px] font-semibold text-[#8DB8FF] underline-offset-2 hover:underline">Volver a la lista</button>
        </div>
        <p className="text-[11px] text-[#B5B5AE]">Solo si DeUna tarda y el cliente te muestra el pago: escribe abajo el «Nro. de transacción» de 12 dígitos de su comprobante y el monto que pagó.</p>
      </div>
    );
  }

  return (
    <div className="space-y-1.5 rounded-lg border border-[#3A3A36] bg-[#171814] p-2.5">
      <div className="flex items-center gap-2">
        <span className="inline-flex h-[20px] items-center rounded-full bg-[#8DB8FF]/[0.13] px-2 text-[11px] font-semibold text-[#8DB8FF]">DeUna</span>
        <b className="text-xs text-[#F0F0EC]">Elige el pago que recibiste</b>
        {puedeQR && !q.cobro && (
          <button type="button" disabled={q.pidiendo} onClick={pedirQR} aria-label={`Mostrar QR de DeUna por ${usdQR(montoQR!)}`}
            className="ml-auto inline-flex items-center gap-1 rounded border border-[#D7FF4F]/70 bg-[#D7FF4F]/10 px-2 py-0.5 text-[11px] font-bold text-[#D7FF4F] disabled:opacity-50">
            <QrCode size={12} aria-hidden />{q.pidiendo ? "…" : `QR ${usdQR(montoQR!)}`}
          </button>
        )}
        <button type="button" aria-label="Actualizar" onClick={() => setVuelta((n) => n + 1)} className={`${puedeQR && !q.cobro ? "" : "ml-auto "}text-[#B5B5AE]`}><RefreshCw size={12} /></button>
      </div>
      {q.error && <p className="text-[11px] text-[#FF7A70]">{q.error}</p>}
      {q.cobro ? <EsperandoQR q={q} onOtro={pedirQR} /> : (<>
      <p className="text-[11px] text-[#B5B5AE]">Pagos DeUna sin asignar de los últimos 3 días.</p>
      {lista === null && <p className="flex items-center gap-1.5 text-[11px] text-[#B5B5AE]"><Loader2 size={12} className="animate-spin motion-reduce:animate-none" aria-hidden /> Buscando pagos…</p>}
      {lista && lista.length === 0 && (
        <p className="text-[11px] text-[#B5B5AE]">{error || "Todavía no aparece ninguno: espera unos segundos o escribe el número a mano."}</p>
      )}
      {lista?.map((p) => {
        const on = !!referencia && referencia.trim() === p.referencia;
        return (
          <button key={p.codigo} type="button" aria-pressed={on} onClick={() => onElegir({ referencia: p.referencia, monto: p.monto })}
            className={`grid w-full grid-cols-[14px_1fr_auto] items-center gap-x-2.5 gap-y-0.5 rounded-lg border px-2.5 py-2 text-left text-xs ${on ? "border-[#56E3A4] bg-[#56E3A4]/[0.07]" : "border-[#3A3A36] bg-[#1E1F1C]"}`}>
            <span className={`h-3.5 w-3.5 rounded-full border-2 ${on ? "border-[#56E3A4] bg-[radial-gradient(#56E3A4_40%,transparent_45%)]" : "border-[#6A6A62]"}`} aria-hidden />
            <b className="text-[#F0F0EC]">{p.pagador || "Cliente DeUna"} · {cuandoPago(p.pagadoEn)}</b>
            <b className="tabular-nums text-[#F0F0EC]">{usd(p.monto)}</b>
            <span />
            <span className="tabular-nums text-[#B5B5AE]">{[p.cedula ? `cédula ${p.cedula}` : "", `transferencia ${p.referencia}`].filter(Boolean).join(" · ")}</span>
            <span />
          </button>
        );
      })}
      <p className="text-[11px] text-[#B5B5AE]">El número y el monto se llenan solos y no se pueden cambiar: un mismo pago no se registra dos veces.</p>
      <button type="button" onClick={() => onManual(true)} className="text-[11px] font-semibold text-[#8DB8FF] underline-offset-2 hover:underline">¿DeUna tarda y el cliente te muestra el pago? Escribir el número</button>
      </>)}
    </div>
  );
}
