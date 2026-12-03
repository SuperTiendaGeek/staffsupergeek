"use client";

import { ElegirPagoDeUna } from "@/components/pagos-en-linea/ElegirPagoDeUna";
import { esNumeroDeUna } from "@/lib/pagos-en-linea/abono-deuna";
import { useEffect, useState } from "react";
import { X, DollarSign } from "lucide-react";
import { METODOS_COBRO_NUEVO, etiquetaMetodoPago, requiereNumeroTransaccion } from "@/types/abonos";
import { METODO_SALDO_A_FAVOR, maximoUsable } from "@/lib/saldo-favor/reglas";
import { avisoAbonoDeMas } from "@/lib/cobros/aviso-abono";

function defaultEcuadorDatetime(): string {
  // Return current time as YYYY-MM-DDTHH:mm in Ecuador timezone (UTC-5)
  const now = new Date();
  const ec = new Date(now.getTime() - 5 * 60 * 60 * 1000);
  return ec.toISOString().slice(0, 16);
}

// El mismo modal sirve para la operación (su pantalla) y, desde el punto 1 de
// la auditoría ops (27-oct-2026), para cobrar el saldo de una ORDEN desde la
// pantalla de emisión: sin operacionId, registra el abono en la orden por su
// propia ruta (/api/tecnicos/ordenes/[id]/abonos). Un solo formulario de cobro.
type Props = {
  operacionId?: string | null;
  ordenId: string | null;
  /** Monto con el que abre el formulario (p. ej. el saldo por cobrar). */
  montoSugerido?: number;
  /** Lo que falta cobrar en la cuenta (punto 22: avisa si el abono pasa de ahí). */
  saldoPendiente?: number;
  onClose: () => void;
  onSuccess: () => void;
};

export function RegistrarAbonoModal({ operacionId, ordenId, montoSugerido, saldoPendiente, onClose, onSuccess }: Props) {
  const [monto, setMonto] = useState(() => (montoSugerido && montoSugerido > 0 ? montoSugerido.toFixed(2) : ""));
  const [metodoPago, setMetodoPago] = useState<string>("Efectivo");
  const [fechaAbono, setFechaAbono] = useState(defaultEcuadorDatetime);
  const [comprobante, setComprobante] = useState<File | null>(null);
  const [numeroTransaccion, setNumeroTransaccion] = useState("");
  /** Fase 2 DeUna: número escrito a mano (excepción) en vez de elegido de la lista. */
  const [deUnaManual, setDeUnaManual] = useState(false);
  const [observacion, setObservacion] = useState("");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");

  // Auditoría ops, punto 13B: si el cliente tiene saldo a favor, se ofrece
  // como método. No es dinero nuevo: lo registra la ruta del saldo a favor.
  const urlSaldo = operacionId
    ? `/api/operaciones/${operacionId}/saldo-favor`
    : ordenId
      ? `/api/tecnicos/ordenes/${ordenId}/saldo-favor`
      : null;
  const [saldoAFavor, setSaldoAFavor] = useState(0);
  useEffect(() => {
    if (!urlSaldo) return;
    let vivo = true;
    fetch(urlSaldo)
      .then((r) => r.json())
      .then((j) => { if (vivo) setSaldoAFavor(j?.success ? Number(j.data?.disponible) || 0 : 0); })
      .catch(() => { if (vivo) setSaldoAFavor(0); });
    return () => { vivo = false; };
  }, [urlSaldo]);
  const usaSaldo = metodoPago === METODO_SALDO_A_FAVOR;

  const montoNum = parseFloat(monto);
  const montoValido = !isNaN(montoNum) && montoNum > 0;

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!montoValido) {
      setError("El monto debe ser mayor a 0.");
      return;
    }
    if (metodoPago === "DeUna" && !deUnaManual && !numeroTransaccion.trim()) {
      setError("Elige el pago DeUna de la lista.");
      return;
    }
    if (metodoPago === "DeUna" && deUnaManual && !esNumeroDeUna(numeroTransaccion)) {
      setError("El número DeUna tiene 12 dígitos: es el «Nro. de transacción» del comprobante de DeUna.");
      return;
    }
    if (requiereNumeroTransaccion(metodoPago) && !numeroTransaccion.trim()) {
      setError(`El número de transacción es obligatorio para el método "${metodoPago}".`);
      return;
    }

    setLoading(true);
    setError("");

    try {
      if (usaSaldo) {
        if (!urlSaldo) { setError("Falta la orden o la operación."); return; }
        const res = await fetch(urlSaldo, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ accion: "usar", monto: montoNum }),
        });
        const data = (await res.json()) as { success: boolean; error?: string };
        if (!res.ok || !data.success) { setError(data.error ?? "No se pudo usar el saldo a favor."); return; }
        onSuccess();
        return;
      }
      if (!operacionId) {
        // Abono directo a la orden (sin operación vinculada).
        if (!ordenId) { setError("Falta la orden."); return; }
        const fdOrden = new FormData();
        fdOrden.set("fecha", fechaAbono.slice(0, 10));
        fdOrden.set("monto", String(montoNum));
        fdOrden.set("metodoPago", metodoPago);
        if (numeroTransaccion.trim()) fdOrden.set("numeroTransaccion", numeroTransaccion.trim());
        if (observacion.trim()) fdOrden.set("observacion", observacion.trim());
        if (comprobante) fdOrden.set("comprobanteArchivo", comprobante);
        const resOrden = await fetch(`/api/tecnicos/ordenes/${ordenId}/abonos`, { method: "POST", body: fdOrden });
        const dataOrden = (await resOrden.json()) as { success: boolean; error?: string };
        if (!resOrden.ok || !dataOrden.success) { setError(dataOrden.error ?? "Error al registrar el abono."); return; }
        onSuccess();
        return;
      }

      const fd = new FormData();
      fd.set("monto", String(montoNum));
      fd.set("metodoPago", metodoPago);
      // Append Ecuador offset so Airtable stores the correct timezone
      fd.set("fechaAbono", `${fechaAbono}:00.000-05:00`);
      fd.set("ordenId", ordenId ?? "");
      if (numeroTransaccion.trim()) fd.set("numeroTransaccion", numeroTransaccion.trim());
      if (observacion.trim()) fd.set("observacion", observacion.trim());
      if (comprobante) fd.set("comprobante", comprobante);

      const res = await fetch(`/api/operaciones/${operacionId}/abonos`, {
        method: "POST",
        body: fd,
      });

      const data = (await res.json()) as { success: boolean; error?: string };
      if (!res.ok || !data.success) {
        setError(data.error ?? "Error al registrar el abono.");
        return;
      }

      onSuccess();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Error de conexión.");
    } finally {
      setLoading(false);
    }
  }

  return (
    <>
      {/* Overlay */}
      <div
        className="fixed inset-0 z-50 bg-black/70 backdrop-blur-sm"
        onClick={loading ? undefined : onClose}
        aria-hidden="true"
      />

      {/* Dialog */}
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="abono-modal-title"
        className="fixed left-1/2 top-1/2 z-50 w-full max-w-md -translate-x-1/2 -translate-y-1/2 rounded-xl border border-[#3A3A36] bg-[#1E1F1C] shadow-2xl shadow-black/60"
      >
        {/* Header */}
        <div className="flex items-center justify-between border-b border-[#3A3A36] px-5 py-4">
          <div className="flex items-center gap-2">
            <DollarSign size={15} className="text-[#D7FF4F]" />
            <h2 id="abono-modal-title" className="text-sm font-semibold text-[#F0F0EC]">
              Registrar abono
            </h2>
            {operacionId && ordenId && (
              <span className="rounded-full bg-[#78B7FF]/10 px-2 py-0.5 text-[10px] font-medium text-[#78B7FF]">
                + orden vinculada
              </span>
            )}
          </div>
          <button
            type="button"
            onClick={onClose}
            disabled={loading}
            className="rounded-full p-1 text-[#6B6B66] transition hover:bg-[#3A3A36] hover:text-[#F0F0EC] disabled:pointer-events-none"
            aria-label="Cerrar"
          >
            <X size={15} />
          </button>
        </div>

        {/* Form */}
        <form onSubmit={handleSubmit} className="flex flex-col gap-4 p-5">
          {error && (
            <div className="rounded-lg border border-red-500/30 bg-red-500/10 px-3 py-2 text-sm text-red-300">
              {error}
            </div>
          )}

          {/* Monto */}
          <div className="flex flex-col gap-1.5">
            <label htmlFor="abono-monto" className="text-xs font-medium text-[#8A8A80]">
              Monto <span className="text-[#FF5A4F]">*</span>
            </label>
            <div className="relative">
              <span className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-sm text-[#6B6B66]">
                $
              </span>
              <input
                id="abono-monto"
                type="number"
                step="0.01"
                min="0.01"
                value={monto}
                onChange={(e) => setMonto(e.target.value)}
                readOnly={metodoPago === "DeUna" && !deUnaManual && !!numeroTransaccion}
                title={metodoPago === "DeUna" && !deUnaManual && !!numeroTransaccion ? "Monto del pago DeUna elegido" : undefined}
                required
                disabled={loading}
                placeholder="0.00"
                autoFocus
                className="w-full rounded-lg border border-[#3A3A36] bg-[#252622] py-2.5 pl-7 pr-3 text-sm text-[#F0F0EC] placeholder-[#4A4A46] outline-none transition focus:border-[#D7FF4F]/60 focus:ring-1 focus:ring-[#D7FF4F]/20 disabled:opacity-50"
              />
            </div>
            {saldoPendiente !== undefined && montoValido && avisoAbonoDeMas(montoNum, saldoPendiente) && (
              <p className="text-[11px] leading-snug text-[#F0C75E] animate-[sg-entrada_180ms_ease-out]">{avisoAbonoDeMas(montoNum, saldoPendiente)}</p>
            )}
          </div>

          {/* Método de Pago */}
          <div className="flex flex-col gap-1.5">
            <label htmlFor="abono-metodo" className="text-xs font-medium text-[#8A8A80]">
              Método de Pago <span className="text-[#FF5A4F]">*</span>
            </label>
            <select
              id="abono-metodo"
              value={metodoPago}
              onChange={(e) => {
                setMetodoPago(e.target.value);
                setDeUnaManual(false);
                if (metodoPago === "DeUna" || e.target.value === "DeUna") setNumeroTransaccion("");
                if (e.target.value === METODO_SALDO_A_FAVOR) {
                  const usable = maximoUsable(saldoAFavor, montoSugerido ?? saldoAFavor);
                  if (usable > 0) setMonto(usable.toFixed(2));
                }
              }}
              required
              disabled={loading}
              className="w-full rounded-lg border border-[#3A3A36] bg-[#252622] px-3 py-2.5 text-sm text-[#F0F0EC] outline-none transition focus:border-[#D7FF4F]/60 focus:ring-1 focus:ring-[#D7FF4F]/20 disabled:opacity-50"
            >
              {/* Auditoría ops, punto 1: solo métodos con cuenta real, y cada
                  uno dice a qué cuenta entra (Banco Pichincha ≠ DeUna). */}
              {saldoAFavor > 0.01 && (
                <option value={METODO_SALDO_A_FAVOR}>Saldo a favor del cliente · disponible ${saldoAFavor.toFixed(2)}</option>
              )}
              {METODOS_COBRO_NUEVO.map((m) => (
                <option key={m} value={m}>
                  {etiquetaMetodoPago(m)}
                </option>
              ))}
            </select>
          </div>

          {/* Fecha */}
          <div className="flex flex-col gap-1.5">
            <label htmlFor="abono-fecha" className="text-xs font-medium text-[#8A8A80]">
              Fecha y hora <span className="text-[#FF5A4F]">*</span>
            </label>
            <input
              id="abono-fecha"
              type="datetime-local"
              value={fechaAbono}
              onChange={(e) => setFechaAbono(e.target.value)}
              required
              disabled={loading}
              className="w-full rounded-lg border border-[#3A3A36] bg-[#252622] px-3 py-2.5 text-sm text-[#F0F0EC] outline-none transition focus:border-[#D7FF4F]/60 focus:ring-1 focus:ring-[#D7FF4F]/20 disabled:opacity-50 [color-scheme:dark]"
            />
          </div>

          {!usaSaldo && (<>
          {/* Comprobante */}
          <div className="flex flex-col gap-1.5">
            <label htmlFor="abono-comprobante" className="text-xs font-medium text-[#8A8A80]">
              Comprobante (opcional)
            </label>
            <input
              id="abono-comprobante"
              type="file"
              accept="image/*,application/pdf"
              onChange={(e) => setComprobante(e.target.files?.[0] ?? null)}
              disabled={loading}
              className="w-full cursor-pointer rounded-lg border border-[#3A3A36] bg-[#252622] px-3 py-2 text-xs text-[#8A8A80] transition file:mr-3 file:cursor-pointer file:rounded-full file:border-0 file:bg-[#3A3A36] file:px-3 file:py-1 file:text-xs file:font-medium file:text-[#F0F0EC] hover:file:bg-[#4A4A46] disabled:opacity-50"
            />
            {comprobante && (
              <p className="text-[11px] text-[#6B6B66]">
                {comprobante.name} ({(comprobante.size / 1024).toFixed(0)} KB)
              </p>
            )}
          </div>

          {/* Maqueta 12b: con DeUna se elige el pago que ya llegó. */}
          {metodoPago === "DeUna" && (
            <ElegirPagoDeUna referencia={numeroTransaccion} manual={deUnaManual}
              cuenta={ordenId ? { origen: "orden", id: ordenId } : operacionId ? { origen: "pedido", id: operacionId } : null}
              montoQR={montoValido ? montoNum : 0}
              onPagadoQR={() => { onSuccess(); }}
              onManual={(m) => { setDeUnaManual(m); setNumeroTransaccion(""); }}
              onElegir={(p) => { setNumeroTransaccion(p.referencia); setMonto(p.monto.toFixed(2)); }} />
          )}

          {/* N° Transacción (con DeUna, solo si se escribe a mano: fase 2) */}
          {(metodoPago !== "DeUna" || deUnaManual) && <div className="flex flex-col gap-1.5">
            <label htmlFor="abono-nro" className="text-xs font-medium text-[#8A8A80]">
              N° de Transacción{" "}
              {requiereNumeroTransaccion(metodoPago) ? (
                <span className="text-[#FF5A4F]">*</span>
              ) : (
                "(opcional)"
              )}
            </label>
            <input
              id="abono-nro"
              type="text"
              value={numeroTransaccion}
              onChange={(e) => setNumeroTransaccion(e.target.value)}
              disabled={loading}
              placeholder={metodoPago === "DeUna" ? "12 dígitos del comprobante DeUna" : "Código o referencia del banco"}
              className="w-full rounded-lg border border-[#3A3A36] bg-[#252622] px-3 py-2.5 text-sm text-[#F0F0EC] placeholder-[#4A4A46] outline-none transition focus:border-[#D7FF4F]/60 focus:ring-1 focus:ring-[#D7FF4F]/20 disabled:opacity-50"
            />
          </div>}
          </>)}

          {/* Observación */}
          <div className="flex flex-col gap-1.5">
            <label htmlFor="abono-obs" className="text-xs font-medium text-[#8A8A80]">
              Observación (opcional)
            </label>
            <textarea
              id="abono-obs"
              value={observacion}
              onChange={(e) => setObservacion(e.target.value)}
              disabled={loading}
              rows={2}
              placeholder="Notas adicionales…"
              className="w-full resize-none rounded-lg border border-[#3A3A36] bg-[#252622] px-3 py-2.5 text-sm text-[#F0F0EC] placeholder-[#4A4A46] outline-none transition focus:border-[#D7FF4F]/60 focus:ring-1 focus:ring-[#D7FF4F]/20 disabled:opacity-50"
            />
          </div>

          {/* Footer */}
          <div className="flex items-center justify-end gap-2 border-t border-[#3A3A36] pt-4">
            <button
              type="button"
              onClick={onClose}
              disabled={loading}
              className="rounded-full border border-[#3A3A36] px-4 py-2 text-sm text-[#8A8A80] transition hover:border-[#5A5A56] hover:text-[#F0F0EC] disabled:opacity-50"
            >
              Cancelar
            </button>
            <button
              type="submit"
              disabled={loading || !montoValido}
              className="inline-flex min-w-[130px] items-center justify-center gap-1.5 rounded-full border border-[#D7FF4F] bg-[#D7FF4F] px-4 py-2 text-sm font-bold text-[#10110E] transition hover:brightness-105 disabled:cursor-not-allowed disabled:opacity-50"
            >
              {loading ? (
                <>
                  <span className="h-3.5 w-3.5 animate-spin rounded-full border-2 border-[#10110E]/30 border-t-[#10110E]" />
                  Guardando…
                </>
              ) : (
                "Guardar abono"
              )}
            </button>
          </div>
        </form>
      </div>
    </>
  );
}
