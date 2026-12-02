"use client";

// Fase 3a DeUna (maqueta 13, aprobada 2-dic-2026): en el cobro de un
// documento (factura y recibo de mostrador, venta adicional, reservas) el
// pago DeUna se ELIGE de un selector compacto en la misma fila. Escribir el
// número es la excepción (Staff/Admin; el servidor exige 12 dígitos).
// Solo pagos reales (los de QA no se usan en documentos).

import { useEffect, useState } from "react";
import { RefreshCw } from "lucide-react";
import { fechaHoraEcuador } from "@/lib/pagos-en-linea/bandeja";

type Reciente = { codigo: string; monto: number; pagador: string; referencia: string; pagadoEn: string; ambiente: string };

const usd = (n: number) => `$${(Math.round(n * 100) / 100).toFixed(2)}`;

export function DeUnaEnCobro({ referencia, manual, onManual, onElegir, disabled = false }: {
  referencia: string;
  manual: boolean;
  onManual: (manual: boolean) => void;
  onElegir: (pago: { referencia: string; monto: number } | null) => void;
  disabled?: boolean;
}) {
  const [lista, setLista] = useState<Reciente[] | null>(null);
  const [vuelta, setVuelta] = useState(0);
  const [sinPermiso, setSinPermiso] = useState(false);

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
  if (manual) {
    return (
      <div className="flex justify-end">
        <button type="button" disabled={disabled} onClick={() => onManual(false)} className={link}>Elegir de la lista</button>
      </div>
    );
  }
  const elegido = lista?.find((p) => p.referencia === referencia);
  return (
    <div className="flex items-center gap-2 animate-[sg-entrada_180ms_ease-out]">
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
            {`${p.pagador || "Cliente DeUna"} · ${fechaHoraEcuador(p.pagadoEn).slice(11)} · ${usd(p.monto)} · ···${p.referencia.slice(-4)}`}
          </option>
        ))}
      </select>
      <button type="button" aria-label="Actualizar pagos DeUna" disabled={disabled} onClick={() => setVuelta((n) => n + 1)} className="text-[#B5B5AE] hover:text-[#F5F5F5]"><RefreshCw size={12} /></button>
      <button type="button" disabled={disabled} onClick={() => onManual(true)} className={link} title="Solo si DeUna tarda y el cliente muestra el pago">Escribir n.º</button>
    </div>
  );
}
