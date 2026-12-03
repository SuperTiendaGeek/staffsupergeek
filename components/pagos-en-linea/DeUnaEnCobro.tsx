"use client";

// Fase 3a DeUna (maqueta 13, aprobada 2-dic-2026): en el cobro de un
// documento (factura y recibo de mostrador, venta adicional, reservas) el
// pago DeUna se ELIGE de un selector compacto en la misma fila. Escribir el
// número es la excepción (Staff/Admin; el servidor exige 12 dígitos).
// Solo pagos reales (los de QA no se usan en documentos).
// Fase 4a (maqueta 14, 3-dic): «QR $X» = QR DeUna con el monto exacto de la
// fila (pantalla del cliente o recuadro aquí); al pagar, la fila se llena sola.

import { useCallback, useEffect, useState } from "react";
import { QrCode, RefreshCw } from "lucide-react";
import { cuandoPago } from "@/lib/pagos-en-linea/bandeja";
import { EsperandoQR, useCobroQR, type CobroQR, type PagoQR } from "@/components/pagos-en-linea/CobroQR";

export type QRDocumento = { monto: number; titulo: string; cliente?: string };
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
  const [recibido, setRecibido] = useState(false);

  const alPagar = useCallback((p: PagoQR) => {
    setRecibido(true);
    onElegir(p);
    setVuelta((n) => n + 1);
  }, [onElegir]);
  const q = useCobroQR(alPagar);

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

  function pedirQR() {
    if (!qr || !(qr.monto > 0)) return;
    setRecibido(false);
    void q.abrir(
      async () => {
        const r = await fetch("/api/pagos-recibidos/cobro-qr", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ monto: qr.monto, detalle: qr.titulo }) });
        const j = (await r.json()) as { success: boolean; data?: CobroQR; error?: string };
        if (!j.success || !j.data) throw new Error(j.error ?? "No se pudo pedir el QR.");
        return j.data;
      },
      (c) => ({
        origen: "documento", id: c.codigo, codigo: qr.titulo, cliente: qr.cliente ?? "", detalle: "",
        lineas: [{ descripcion: qr.titulo, monto: c.monto, nota: "" }],
        total: c.monto, pagado: 0, falta: c.monto, para: "Lo que falta", vasAPagar: c.monto, url: "",
        deuna: { qr: c.qr, codigo: c.codigo, venceEn: c.venceEn },
      }),
    );
  }

  if (sinPermiso) return <p className="text-[11px] text-[#F0C75E]">Los pagos DeUna los registra Staff o Administración.</p>;

  const link = "shrink-0 text-[11px] font-semibold text-[#8DB8FF] hover:underline disabled:opacity-50";
  if (q.cobro) return <EsperandoQR q={q} onOtro={pedirQR} />;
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
    {q.error && <p className="text-[11px] text-[#FF7A70]">{q.error}</p>}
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
        <button type="button" disabled={disabled || q.pidiendo} onClick={pedirQR} aria-label={`Mostrar QR de DeUna por ${usd(qr.monto)}`}
          className="inline-flex shrink-0 items-center gap-1 rounded border border-[#D7FF4F]/70 bg-[#D7FF4F]/10 px-2 py-1 text-[11px] font-bold text-[#D7FF4F] disabled:opacity-50">
          <QrCode size={12} aria-hidden />{q.pidiendo ? "…" : `QR ${usd(qr.monto)}`}
        </button>
      )}
      <button type="button" disabled={disabled} onClick={() => onManual(true)} className={link} title="Solo si DeUna tarda y el cliente muestra el pago">Escribir n.º</button>
    </div>
    </>
  );
}
