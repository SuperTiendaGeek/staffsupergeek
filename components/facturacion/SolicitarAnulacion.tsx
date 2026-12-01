"use client";

import { useEffect, useId, useState } from "react";
import { ERROR_LECTURA_NOTAS_CREDITO, type RevisionAnulacion } from "@/lib/facturacion/anulaciones/notas-credito";

/** Compartido por los dos detalles de factura. Cerrado mientras se comprueban las NC. */
export function SolicitarAnulacion({ recordId, ocupado, solicitando, onSolicitar }: {
  recordId: string;
  ocupado: boolean;
  solicitando: boolean;
  onSolicitar: () => void;
}) {
  const avisoId = useId();
  const [lectura, setLectura] = useState<{ recordId: string; revision: RevisionAnulacion } | null>(null);
  useEffect(() => {
    const control = new AbortController();
    fetch(`/api/facturacion/anulaciones/${recordId}`, { signal: control.signal, cache: "no-store" })
      .then(async (r) => {
        if (!r.ok) throw new Error();
        const j = await r.json();
        if (!j.success || typeof j.data?.permitida !== "boolean" || typeof j.data?.motivo !== "string") throw new Error();
        if (!control.signal.aborted) setLectura({ recordId, revision: j.data });
      })
      .catch(() => {
        if (!control.signal.aborted) setLectura({ recordId, revision: { permitida: false, motivo: ERROR_LECTURA_NOTAS_CREDITO, causa: "lectura" } });
      });
    return () => control.abort();
  }, [recordId]);
  const revision = lectura?.recordId === recordId ? lectura.revision : null;
  return (
    <>
      <button
        type="button"
        disabled={ocupado || !revision?.permitida}
        aria-describedby={revision && !revision.permitida ? avisoId : undefined}
        onClick={onSolicitar}
        className="rounded-full border border-[#3A3A36] px-3 py-1.5 text-xs text-[#A7A7A7] hover:border-red-500/60 hover:text-red-300 disabled:opacity-40"
      >
        {solicitando ? "Registrando…" : !revision ? "Revisando notas de crédito…" : "⊘ Solicitar anulación"}
      </button>
      {revision && !revision.permitida ? (
        <p id={avisoId} role="alert" className="basis-full text-xs text-red-300">{revision.motivo}</p>
      ) : null}
    </>
  );
}
