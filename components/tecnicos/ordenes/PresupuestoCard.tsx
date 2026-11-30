"use client";

// Tarjeta "Presupuesto" de la orden de reparación.
//
// El técnico arma aquí lo que le va a proponer al cliente —servicios,
// repuestos y productos digitales— SIN comprometer nada: no se reserva ningún
// repuesto, no se asigna ninguna licencia y la Cuenta no cambia.
//
// Aprobado = cargado. Cuando el cliente aprueba desde el enlace, lo aprobado se
// carga solo a la orden en la misma respuesta (enlace.ts). Si aprueba en la
// tienda o por teléfono, "Aprobado en tienda" hace lo mismo (ver
// lib/tecnicos/presupuesto/cargar.ts). Desde ese momento afecta al inventario,
// a la cuenta y a la factura o recibo. Lo que no se pudo cargar (sin stock, sin
// licencia libre) queda "Aprobada" con su motivo y se reintenta con
// "Reintentar carga".

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import {
  subtotalLinea, esEditable, aceptaVincularArticulo, fasePedido, normalizarPrioridad, PRIORIDADES, NOTA_CLIENTE_MAX, estadoVisible,
  type TonoEstado,
  type Prioridad,
  type LineaPresupuesto, type TipoLinea, type EstadoPresupuesto, type PasoCarga, type InfoPedido, type FasePedido,
  type ReversasLinea, type AccionReversa, type AccionRetiro,
} from "@/lib/tecnicos/presupuesto/reglas";
import { EntregaProductoDigital, type ProductoDigitalEntrega } from "./EntregaProductoDigital";
import { EntregarLicencia } from "./EntregarLicencia";
import { PedidoAparteDialog } from "./PedidoAparteDialog";
import { EstadoTrabajo } from "./EstadoTrabajo";
import { CopyableSKU } from "@/components/ui/copyable-sku";
import { resumenTrabajos, type TrabajoVisible } from "@/lib/tecnicos/presupuesto/trabajo";
import type { ResumenPresupuesto } from "@/lib/tecnicos/orden/etapas";
import { PIEZAS_RETIRADAS } from "@/lib/garantias/reglas";
import { fechaCorta, textoOrigen, textoPlazo, type OrigenGarantia } from "@/lib/garantias/plazos";
import { avisoDecisionLinea, seleccionableParaCarga } from "@/lib/tecnicos/presupuesto/presentacion";
import { enlaceSolicitudCompra } from "@/lib/compras/navegacion";
import { AvisoNovedadVenta, cerrarNovedadesVendidas, type EstadoAvisoNovedad } from "@/components/shipping-v2/novedades/AvisoNovedadVenta";

type CatServicio = { id: string; nombre: string; descripcion: string | null; costoSugerido: number | null; activo: boolean };
type ItemStock   = { id: string; sku: string; nombre: string; precioVentaFinal: number | null; detalle?: string };
type CatDigital  = { id: string; productoBase: string; marca: string | null; precioVentaCatalogo: number | null };
type Totales     = { propuesto: number; aprobado: number; pendienteDeCargar: number; rechazado: number };
type Resultado   = PasoCarga & { cargada: boolean; esperandoPedido?: boolean; error?: string };
type OpcionesPedido = { proveedores: Array<{ id: string; nombre: string }>; tiempos: string[]; categorias: string[] };

const FASE_PEDIDO: Record<FasePedido, { texto: string; clase: string }> = {
  cotizado:         { texto: "Cotizado al cliente",          clase: "text-[var(--sg-text-secondary)]" },
  vencido:          { texto: "Cotización rechazada o vencida", clase: "text-[var(--sg-danger)]" },
  esperando_pedido: { texto: "Aprobado · falta pedirlo al proveedor", clase: "text-[var(--sg-warning)]" },
  en_camino:        { texto: "Pedido · en camino",            clase: "text-[var(--sg-info)]" },
  recibido:         { texto: "Llegó a la tienda",             clase: "text-[var(--sg-success)]" },
  sin_articulo:     { texto: "En Pedido sin artículo (revisar en Operaciones)", clase: "text-[var(--sg-danger)]" },
  articulo_cancelado: { texto: "Artículo cancelado en Shipping", clase: "text-[var(--sg-danger)]" },
  vendido:          { texto: "Facturado / con recibo",         clase: "text-[var(--sg-success)]" },
};

const REVERSA_TEXTO: Record<AccionReversa | AccionRetiro, { boton: string; ayuda: string; placeholder: string }> = {
  quitar:    { boton: "Quitar",    ayuda: "Se quita de la orden y deja de cobrarse: el repuesto vuelve al inventario, el servicio se borra o el código digital queda libre. La línea queda como constancia y el cliente la verá anulada.", placeholder: "Motivo (ej. el cliente cambió de opinión)" },
  modificar: { boton: "Modificar", ayuda: "Se quita de la orden y vuelve a Propuesta para que la edites. El cliente debe volver a aprobarla; mientras tanto no se cobra y un repuesto queda libre (otra orden podría tomarlo).", placeholder: "Qué cambia (ej. precio acordado con el cliente)" },
  cancelar:  { boton: "El cliente desiste", ayuda: "La línea queda rechazada; si ya se pidió, el artículo se cancela y deja de cobrarse.", placeholder: "Motivo (ej. el cliente decidió no reparar)" },
  recotizar: { boton: "Recotizar",          ayuda: "El proveedor no lo tiene o hay otra alternativa: esta línea queda como constancia y se abre una propuesta nueva para volver a aprobar.", placeholder: "Motivo (ej. eBay sin stock)" },
  liberar:   { boton: "Liberar a inventario", ayuda: "Ya llegó y el cliente no lo quiere: queda como inventario de la tienda y deja de cobrársele.", placeholder: "Motivo" },
};

const mon = (n: number) => `$${(n || 0).toFixed(2)}`;

// El texto sale de estadoVisible() (reglas.ts): "Cargada" ya no se muestra.
// Fase 2: chip de la compra (esperando pago, falta pedir, en camino, llegó…).
const CHIP_COMPRA: Record<string, string> = {
  exito: "border-[var(--sg-success)] text-[var(--sg-success)]",
  aviso: "border-[var(--sg-warning)] text-[var(--sg-warning)]",
  peligro: "border-[var(--sg-danger)] text-[var(--sg-danger)]",
  info: "border-[var(--sg-info)] text-[var(--sg-info)]",
  neutro: "border-[var(--sg-border)] text-[var(--sg-text-muted)]",
};

const TONO_BADGE: Record<TonoEstado, string> = {
  neutro:  "border-[var(--sg-border)] text-[var(--sg-text-secondary)]",
  aviso:   "border-[var(--sg-warning)] text-[var(--sg-warning)] bg-[var(--sg-warning-soft)]",
  exito:   "border-[var(--sg-success)] text-[var(--sg-success)] bg-[var(--sg-success-soft)]",
  peligro: "border-[var(--sg-danger)]/60 text-[var(--sg-danger)]",
};
const PRESUPUESTO_TEXTO: Record<EstadoPresupuesto, string> = {
  sin_presupuesto: "Sin presupuesto", propuesto: "Esperando respuesta del cliente", aprobado: "Aprobado", rechazado: "Rechazado",
};

const BTN = "inline-flex h-8 items-center justify-center rounded-[var(--sg-radius-sm)] border px-3 text-xs font-semibold transition disabled:cursor-not-allowed disabled:opacity-50";
const BTN_SEC = `${BTN} border-[var(--sg-border)] bg-[var(--sg-card)] text-[var(--sg-text-secondary)] hover:border-[var(--sg-lime)] hover:text-[var(--sg-text-primary)]`;
const BTN_PRI = `${BTN} border-[var(--sg-lime)] bg-[var(--sg-lime)] text-[var(--sg-text-on-accent)] hover:brightness-105`;
const INPUT = "w-full rounded-[var(--sg-radius-sm)] border border-[var(--sg-border)] bg-[var(--sg-panel)] px-2.5 py-1.5 text-sm text-[var(--sg-text-primary)] placeholder:text-[var(--sg-text-muted)] focus:border-[var(--sg-lime)] focus:outline-none";

// ─── Garantía: "¿Qué falló?" (punto 20) ──────────────────────────────────────
// Lo que el cliente compró o recibió en garantía, con su plazo. Vencida o sin
// documento = cortesía (la confirma un administrador).
const SIN_DOCUMENTO = "__sin_documento__";
function ElegirOrigenGarantia({ ordenId, valor, onCambio }: { ordenId: string; valor: string; onCambio: (clave: string) => void }) {
  const [origenes, setOrigenes] = useState<OrigenGarantia[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let vivo = true;
    fetch(`/api/tecnicos/ordenes/${encodeURIComponent(ordenId)}/garantia/origenes`).then((r) => r.json())
      .then((j) => { if (vivo) { if (j.success) setOrigenes(j.data); else setError(j.error ?? "No se pudo leer lo que compró el cliente"); } })
      .catch(() => vivo && setError("Error de red"));
    return () => { vivo = false; };
  }, [ordenId]);
  const elegido = origenes?.find((o) => o.clave === valor) ?? null;
  const aviso = valor === SIN_DOCUMENTO ? "Sin documento: solo un administrador la da, como cortesía."
    : elegido && !elegido.vigente ? `Venció el ${fechaCorta(elegido.vence)}: solo un administrador la da, como cortesía.`
    : elegido?.plazo.aviso ?? null;
  return (
    <div className="min-w-[240px] flex-1">
      <select value={valor} onChange={(e) => onCambio(e.target.value)} className={INPUT} aria-label="Qué falló">
        <option value="">{origenes ? "¿Qué falló? (compra o reparación original)…" : error ?? "Cargando compras del cliente…"}</option>
        {origenes?.map((o) => (
          <option key={o.clave} value={o.clave}>
            {o.vigente ? "✓" : "Vencida ·"} {textoOrigen(o)} · {textoPlazo(o.plazo)}{o.vence ? ` hasta ${fechaCorta(o.vence)}` : ""}
          </option>
        ))}
        <option value={SIN_DOCUMENTO}>Sin documento en el sistema (cortesía)</option>
      </select>
      {aviso && <p className="mt-0.5 text-[10.5px] text-[var(--sg-warning)]">{aviso}</p>}
    </div>
  );
}
/** La pantalla manda "" o la clave; "sin documento" viaja como null. */
const claveOrigen = (v: string) => (v && v !== SIN_DOCUMENTO ? v : null);

// ─── Enlace para el cliente (aprobación en línea + PDF) ──────────────────────

type InfoEnlaceUI = { token: string; vence: string; estado: "vigente" | "vencido" | "bloqueado" | "sin_enlace"; url: string; whatsapp: string | null };

function fechaCortaEc(iso: string) {
  const t = Date.parse(iso);
  return Number.isFinite(t) ? new Intl.DateTimeFormat("es-EC", { timeZone: "America/Guayaquil", day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" }).format(new Date(t)) : "";
}

function fechaDiaEc(iso: string) {
  const t = Date.parse(iso);
  return Number.isFinite(t) ? new Intl.DateTimeFormat("es-EC", { timeZone: "America/Guayaquil", day: "numeric", month: "short" }).format(new Date(t)).replace(".", "") : "";
}

const BTN_SM = "inline-flex h-[26px] items-center justify-center rounded-[var(--sg-radius-sm)] border px-2.5 text-[11px] font-semibold transition disabled:cursor-not-allowed disabled:opacity-50";
const BTN_SM_SEC = `${BTN_SM} border-[var(--sg-border)] bg-[var(--sg-card)] text-[var(--sg-text-secondary)] hover:border-[var(--sg-lime)] hover:text-[var(--sg-text-primary)]`;
const BTN_SM_PRI = `${BTN_SM} border-[var(--sg-lime)] bg-[var(--sg-lime)] text-[var(--sg-text-on-accent)] hover:brightness-105`;

/**
 * Enlace del cliente en la cabecera de «Trabajos» (rediseño R1, tablero 1):
 * «Enlace · vigente hasta 29 nov» (abre el enlace como lo ve el cliente),
 * Copiar · WhatsApp · PDF; vencido → «Renovar y copiar». Copiar o abrir
 * WhatsApp marca «Presupuesto enviado» (las etapas pasan a esperar al cliente).
 */
function EnlaceCliente({ ordenId, hayLineas, onEnviado }: { ordenId: string; hayLineas: boolean; onEnviado?: (iso: string) => void }) {
  const [info, setInfo] = useState<InfoEnlaceUI | null>(null);
  const [ocupado, setOcupado] = useState(false);
  const [copiado, setCopiado] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const base = `/api/tecnicos/ordenes/${encodeURIComponent(ordenId)}/presupuesto`;

  useEffect(() => {
    let vivo = true;
    fetch(`${base}/enlace`, { cache: "no-store" }).then((r) => r.json()).then((j) => { if (vivo && j.success) setInfo(j.data); }).catch(() => {});
    return () => { vivo = false; };
  }, [base]);

  async function crear(renovar: boolean): Promise<InfoEnlaceUI | null> {
    setOcupado(true); setError(null);
    try {
      const r = await fetch(`${base}/enlace`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ renovar }) });
      const j = await r.json();
      if (!j.success) { setError(j.error ?? "No se pudo crear el enlace"); return null; }
      setInfo(j.data);
      return j.data as InfoEnlaceUI;
    } catch { setError("Error de red"); return null; }
    finally { setOcupado(false); }
  }

  function avisarEnvio(medio: "copiado" | "whatsapp") {
    fetch(`${base}/enlace`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ enviado: medio }) })
      .then((r) => r.json())
      .then((j) => { if (j.success && j.data?.enviado) onEnviado?.(j.data.enviado as string); })
      .catch(() => {});
  }

  async function copiar(url = info?.url) {
    if (!url) return;
    try {
      await navigator.clipboard.writeText(url);
      setCopiado(true);
      setTimeout(() => setCopiado(false), 2000);
      avisarEnvio("copiado");
    } catch { setError("No se pudo copiar; ábrelo y copia la dirección."); }
  }

  if (!hayLineas) return null;
  const estado = info?.url ? info.estado : "sin_enlace";
  const etiqueta = estado === "vigente" ? `vigente hasta ${fechaDiaEc(info!.vence)}` : estado === "vencido" ? "venció" : estado === "bloqueado" ? "bloqueado 30 min" : "";
  const tono = estado === "vigente" ? "text-[var(--sg-text-secondary)]" : estado === "vencido" ? "text-[var(--sg-warning)]" : "text-[var(--sg-danger)]";
  return (
    <span className="flex flex-wrap items-center gap-1.5">
      {error && <span className="text-[11px] text-[var(--sg-danger)]">{error}</span>}
      {info?.url && (
        <a href={info.url} target="_blank" rel="noopener noreferrer" title={estado === "bloqueado" ? "Bloqueado por intentos fallidos de cédula. Ábrelo como el cliente." : "Abrir el enlace como lo ve el cliente"}
          className="mr-0.5 text-xs text-[var(--sg-text-muted)] transition hover:text-[var(--sg-text-primary)]">
          Enlace · <span className={tono}>{etiqueta}</span>
        </a>
      )}
      {estado === "sin_enlace" ? (
        <button type="button" disabled={ocupado} onClick={() => void crear(false)} className={BTN_SM_PRI}
          title="El cliente revisa y aprueba desde su celular, sin cuenta. Si cambias algo, el mismo enlace le pide aprobar solo el cambio.">
          {ocupado ? "Creando…" : "Crear enlace"}
        </button>
      ) : estado === "vencido" ? (
        <button type="button" disabled={ocupado} onClick={async () => { const d = await crear(true); if (d?.url) await copiar(d.url); }} className={BTN_SM_PRI} title="Le da 7 días más (es el mismo enlace)">
          {ocupado ? "Renovando…" : copiado ? "¡Copiado!" : "Renovar y copiar"}
        </button>
      ) : (
        <>
          <button type="button" onClick={() => void copiar()} className={BTN_SM_SEC}>{copiado ? "¡Copiado!" : "Copiar"}</button>
          {info?.whatsapp && estado === "vigente" && (
            <a href={info.whatsapp} target="_blank" rel="noopener noreferrer" onClick={() => avisarEnvio("whatsapp")} className={BTN_SM_SEC}>WhatsApp</a>
          )}
        </>
      )}
      <a href={`${base}/pdf`} target="_blank" rel="noopener noreferrer" className={BTN_SM_SEC} title="Incluye el enlace y su código QR al pie">PDF</a>
    </span>
  );
}

// ─── Buscadores (solo leen: catálogos e inventario disponible) ─────────────

/** Cierra un desplegable al hacer clic fuera o con Escape. */
function useCerrarFuera(onCerrar: () => void, activo: boolean) {
  const ref = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    if (!activo) return;
    const fuera = (e: MouseEvent | TouchEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) onCerrar();
    };
    const tecla = (e: KeyboardEvent) => { if (e.key === "Escape") onCerrar(); };
    document.addEventListener("mousedown", fuera);
    document.addEventListener("touchstart", fuera);
    document.addEventListener("keydown", tecla);
    return () => {
      document.removeEventListener("mousedown", fuera);
      document.removeEventListener("touchstart", fuera);
      document.removeEventListener("keydown", tecla);
    };
  }, [activo, onCerrar]);
  return ref;
}

function useDebounced(valor: string, ms = 300) {
  const [v, setV] = useState(valor);
  useEffect(() => { const t = setTimeout(() => setV(valor), ms); return () => clearTimeout(t); }, [valor, ms]);
  return v;
}

function BuscadorRepuesto({ ordenId, onElegir }: { ordenId: string; onElegir: (i: ItemStock) => void }) {
  const [q, setQ] = useState("");
  const dq = useDebounced(q);
  const [res, setRes] = useState<ItemStock[]>([]);
  const [cargando, setCargando] = useState(false);
  const [abierto, setAbierto] = useState(true);
  const ref = useCerrarFuera(useCallback(() => setAbierto(false), []), abierto);

  // Sin texto trae los repuestos de stock disponibles (así se ve qué hay);
  // con texto, busca por nombre o SKU.
  useEffect(() => {
    let cancel = false;
    setCargando(true);
    const t = dq.trim();
    fetch(`/api/tecnicos/ordenes/${encodeURIComponent(ordenId)}/repuestos-v2/buscar${t ? `?q=${encodeURIComponent(t)}` : ""}`)
      .then((r) => r.json()).then((j) => { if (!cancel) setRes(j.success ? j.data : []); })
      .catch(() => { if (!cancel) setRes([]); }).finally(() => { if (!cancel) setCargando(false); });
    return () => { cancel = true; };
  }, [dq, ordenId]);

  return (
    <div className="relative" ref={ref}>
      <input autoFocus value={q} onFocus={() => setAbierto(true)} onChange={(e) => { setQ(e.target.value); setAbierto(true); }}
        placeholder="Buscar repuesto en inventario (nombre o SKU)…" className={INPUT} />
      {abierto && (
        <ul className="absolute left-0 right-0 top-full z-[120] mt-1 max-h-72 overflow-auto rounded-[var(--sg-radius-md)] border border-[var(--sg-border)] bg-[var(--sg-bg)] shadow-2xl">
          {cargando && <li className="px-3 py-2 text-xs text-[var(--sg-text-muted)]">Buscando…</li>}
          {!cargando && res.length === 0 && (
            <li className="px-3 py-2 text-xs text-[var(--sg-text-muted)]">
              {q.trim() ? "Ningún repuesto disponible con ese nombre o SKU." : "No hay repuestos de stock disponibles ahora mismo. Usa “Bajo pedido”."}
            </li>
          )}
          {res.map((i) => (
            <li key={i.id}>
              <button type="button" onClick={() => { onElegir(i); setQ(""); setAbierto(false); }} className="flex w-full items-center justify-between gap-3 px-3 py-2 text-left text-sm hover:bg-[var(--sg-card)]">
                <span className="min-w-0"><span className="block truncate text-[var(--sg-text-primary)]">{i.nombre}</span><span className="text-[10px] text-[var(--sg-text-muted)]">{i.sku}{i.detalle ? ` · ${i.detalle}` : ""}</span></span>
                <span className="shrink-0 text-xs font-semibold text-[var(--sg-lime)]">{i.precioVentaFinal !== null ? mon(i.precioVentaFinal) : "sin precio"}</span>
              </button>
            </li>
          ))}
          {!cargando && res.length > 0 && (
            <li className="border-t border-[var(--sg-divider)] px-3 py-1.5 text-[10px] text-[var(--sg-text-muted)]">{res.length} repuesto(s) disponibles{q.trim() ? " con ese texto" : ""}</li>
          )}
        </ul>
      )}
    </div>
  );
}

// ─── Formulario de línea nueva ────────────────────────────────────────────────

type Borrador = {
  tipo: TipoLinea; descripcion: string; cantidad: string; precio: string;
  servicioCatalogoId: string | null; itemId: string | null; itemSku: string | null; productoCatalogoId: string | null;
  // Bajo pedido
  proveedorId: string; categoria: string; costo: string; url: string; tiempo: string;
  prioridad: Prioridad; notaCliente: string; alternativaDe: string;
  // Garantía SUPER GEEK (punto 20): $0 al cliente, con motivo.
  garantia: boolean; motivoGarantia: string; origenGarantia: string;
};
const BORRADOR_VACIO = (tipo: TipoLinea): Borrador => ({
  tipo, descripcion: "", cantidad: "1", precio: "", servicioCatalogoId: null, itemId: null, itemSku: null, productoCatalogoId: null,
  proveedorId: "", categoria: "Repuesto", costo: "", url: "", tiempo: "",
  prioridad: "Recomendada", notaCliente: "", alternativaDe: "",
  garantia: false, motivoGarantia: "", origenGarantia: "",
});

// ─── Prioridad y alternativas ────────────────────────────────────────────────

const PRIORIDAD_ESTILO: Record<Prioridad, { clase: string; ayuda: string }> = {
  Necesaria:   { clase: "border-[var(--sg-danger)]/60 text-[var(--sg-danger)]",   ayuda: "Sin esto no se puede reparar." },
  Recomendada: { clase: "border-[var(--sg-warning)]/60 text-[var(--sg-warning)]", ayuda: "El técnico lo aconseja; la reparación sigue sin esto." },
  Opcional:    { clase: "border-[var(--sg-info)]/60 text-[var(--sg-info)]",       ayuda: "Mejora sugerida." },
};

function InsigniaPrioridad({ p }: { p: Prioridad | undefined }) {
  const v = normalizarPrioridad(p);
  return <span title={PRIORIDAD_ESTILO[v].ayuda} className={`mr-1 inline-block rounded-full border px-1.5 py-px text-[9px] font-bold uppercase tracking-wide ${PRIORIDAD_ESTILO[v].clase}`}>{v}</span>;
}

function SelectorPrioridad({ valor, onCambio }: { valor: Prioridad; onCambio: (p: Prioridad) => void }) {
  return (
    <div className="flex flex-wrap gap-1.5">
      {PRIORIDADES.map((p) => (
        <button key={p} type="button" onClick={() => onCambio(p)} title={PRIORIDAD_ESTILO[p].ayuda}
          className={`h-7 rounded-full border px-3 text-[11px] font-semibold transition ${valor === p ? `${PRIORIDAD_ESTILO[p].clase} bg-[var(--sg-card)]` : "border-[var(--sg-border)] text-[var(--sg-text-muted)] hover:text-[var(--sg-text-primary)]"}`}>
          {p}
        </button>
      ))}
    </div>
  );
}

/** Nota para el cliente + "es alternativa de…" (lo comparten el alta y el ajuste). */
function CamposCliente({ prioridad, nota, alternativaDe, propuestas, onCambio, mostrarAlternativa = true }: {
  prioridad: Prioridad; nota: string; alternativaDe: string;
  propuestas: LineaPresupuesto[]; mostrarAlternativa?: boolean;
  onCambio: (c: Partial<{ prioridad: Prioridad; notaCliente: string; alternativaDe: string }>) => void;
}) {
  return (
    <div className="space-y-2 rounded-[var(--sg-radius-sm)] border border-[var(--sg-border)] bg-[var(--sg-card)] p-2.5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="text-[11px] font-semibold text-[var(--sg-text-secondary)]">¿Qué tan necesaria es?</span>
        <SelectorPrioridad valor={prioridad} onCambio={(p) => onCambio({ prioridad: p })} />
      </div>
      {mostrarAlternativa && propuestas.length > 0 && (
        <select value={alternativaDe} onChange={(e) => onCambio({ alternativaDe: e.target.value })} className={INPUT}>
          <option value="">No es alternativa de otra línea</option>
          {propuestas.map((l) => <option key={l.id} value={l.id}>Alternativa de: {l.descripcion} ({mon(l.precioUnitario)})</option>)}
        </select>
      )}
      <textarea value={nota} onChange={(e) => onCambio({ notaCliente: e.target.value.slice(0, NOTA_CLIENTE_MAX) })} rows={2}
        placeholder="Nota para el cliente (opcional): por qué es necesaria o qué gana si la aprueba. La ve en el enlace y en el PDF."
        className={`${INPUT} resize-y`} />
      {alternativaDe && <p className="text-[10px] text-[var(--sg-text-muted)]">El cliente elige solo una de las alternativas. Comparten la prioridad.</p>}
    </div>
  );
}

function FormLinea({ ordenId, onCreada, onCancelar, inicial, propuestas, esAdmin = false }: {
  ordenId: string; onCreada: () => void; onCancelar: () => void;
  /** Un administrador agrega la garantía ya confirmada. */
  esAdmin?: boolean;
  /** Líneas Propuesta de la orden (para marcar "alternativa de"). */
  propuestas: LineaPresupuesto[];
  /** Recotizar: arranca con los datos del repuesto que se reemplaza. */
  inicial?: Borrador | null;
}) {
  const [b, setB] = useState<Borrador>(inicial ?? BORRADOR_VACIO("Servicio"));
  const [modoRepuesto, setModoRepuesto] = useState<"inventario" | "pedido">(inicial ? "pedido" : "inventario");
  const [opcionesPedido, setOpcionesPedido] = useState<OpcionesPedido | null>(null);
  const [servicios, setServicios] = useState<CatServicio[]>([]);
  const [digitales, setDigitales] = useState<CatDigital[]>([]);
  const [q, setQ] = useState("");
  const [guardando, setGuardando] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [listaAbierta, setListaAbierta] = useState(true);
  // Punto 8b: si el repuesto del inventario tiene una novedad abierta, hay que aclarar cómo se usa.
  const [avisoNovedad, setAvisoNovedad] = useState<EstadoAvisoNovedad | null>(null);
  // "+ Crear servicio nuevo": antes solo existía en la tarjeta Servicios (fase 4
  // la quitó). Crea el servicio en el catálogo y lo deja elegido en la línea.
  const [nuevoServicio, setNuevoServicio] = useState<{ nombre: string; costo: string; guardando: boolean; error: string | null } | null>(null);
  const refLista = useCerrarFuera(useCallback(() => setListaAbierta(false), []), listaAbierta);
  const totalCatalogo = b.tipo === "Servicio" ? servicios.length : b.tipo === "Producto digital" ? digitales.length : 0;

  useEffect(() => {
    if (b.tipo === "Servicio" && servicios.length === 0) {
      fetch("/api/tecnicos/catalogo/servicios").then((r) => r.json()).then((j) => j.success && setServicios((j.data as CatServicio[]).filter((s) => s.activo !== false))).catch(() => {});
    }
    if (b.tipo === "Repuesto" && modoRepuesto === "pedido" && !opcionesPedido) {
      fetch("/api/tecnicos/presupuesto/opciones-pedido").then((r) => r.json()).then((j) => j.success && setOpcionesPedido(j.data)).catch(() => {});
    }
    if (b.tipo === "Producto digital" && digitales.length === 0) {
      fetch("/api/tecnicos/catalogo-productos-digitales").then((r) => r.json()).then((j) => j.success && setDigitales(j.data)).catch(() => {});
    }
  }, [b.tipo, modoRepuesto, opcionesPedido, servicios.length, digitales.length]);

  const sugerencias = useMemo(() => {
    const t = q.trim().toLowerCase();
    if (b.tipo === "Servicio") return servicios.filter((s) => !t || s.nombre.toLowerCase().includes(t)).slice(0, 60);
    if (b.tipo === "Producto digital") return digitales.filter((d) => !t || `${d.productoBase} ${d.marca ?? ""}`.toLowerCase().includes(t)).slice(0, 60);
    return [];
  }, [q, b.tipo, servicios, digitales]);

  const esPedido = b.tipo === "Repuesto" && modoRepuesto === "pedido";
  const elegido = b.servicioCatalogoId || b.itemId || b.productoCatalogoId || esPedido;
  const cantidadFija = (b.tipo === "Repuesto" && (!!b.itemId || esPedido)) || b.tipo === "Producto digital";
  const admiteGarantia = b.tipo === "Repuesto" || b.tipo === "Servicio";
  const enGarantia = admiteGarantia && b.garantia;

  function cambiarTipo(t: TipoLinea) { setListaAbierta(true); setNuevoServicio(null); setB({ ...BORRADOR_VACIO(t), prioridad: b.prioridad, notaCliente: b.notaCliente, alternativaDe: b.alternativaDe }); setQ(""); setError(null); setModoRepuesto("inventario"); }

  async function crearServicioCatalogo() {
    if (!nuevoServicio || nuevoServicio.guardando) return;
    const nombre = nuevoServicio.nombre.trim();
    const costoTxt = nuevoServicio.costo.trim();
    const costoSugerido = costoTxt ? parseFloat(costoTxt.replace(",", ".")) : null;
    if (!nombre) { setNuevoServicio({ ...nuevoServicio, error: "Escribe el nombre del servicio." }); return; }
    if (costoSugerido !== null && (!Number.isFinite(costoSugerido) || costoSugerido < 0)) {
      setNuevoServicio({ ...nuevoServicio, error: "El costo sugerido debe ser un número de 0 en adelante." });
      return;
    }
    setNuevoServicio({ ...nuevoServicio, guardando: true, error: null });
    try {
      const r = await fetch("/api/tecnicos/catalogo/servicios", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ nombre, costoSugerido }),
      });
      const j = await r.json();
      if (!r.ok || !j.success) {
        setNuevoServicio((n) => n && { ...n, guardando: false, error: j.error ?? "No se pudo crear el servicio" });
        return;
      }
      const s = j.data as CatServicio;
      setServicios((prev) => [...prev, s].sort((x, y) => x.nombre.localeCompare(y.nombre, "es", { sensitivity: "base" })));
      setNuevoServicio(null);
      setB({ ...b, servicioCatalogoId: s.id, descripcion: s.nombre, precio: s.costoSugerido !== null && s.costoSugerido !== undefined ? String(s.costoSugerido) : "" });
    } catch {
      setNuevoServicio((n) => n && { ...n, guardando: false, error: "Error de red" });
    }
  }

  async function guardar() {
    setError(null);
    const conAviso = b.tipo === "Repuesto" && Boolean(b.itemId);
    if (conAviso && avisoNovedad?.pendiente !== false) { setError("Falta confirmar cómo se usa el repuesto con novedad (cartel amarillo)."); return; }
    const avisoAlGuardar = conAviso ? avisoNovedad : null;
    const descripcionLinea = b.descripcion;
    setGuardando(true);
    try {
      const r = await fetch(`/api/tecnicos/ordenes/${encodeURIComponent(ordenId)}/presupuesto`, {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          tipo: b.tipo, descripcion: b.descripcion,
          cantidad: parseInt(b.cantidad, 10) || 0,
          precioUnitario: enGarantia ? 0 : parseFloat(b.precio.replace(",", ".")) || 0,
          servicioCatalogoId: b.servicioCatalogoId, itemId: b.itemId, productoCatalogoId: b.productoCatalogoId,
          prioridad: b.prioridad, notaCliente: b.notaCliente, alternativaDe: enGarantia ? null : b.alternativaDe || null,
          garantia: enGarantia ? { motivo: b.motivoGarantia, origenClave: claveOrigen(b.origenGarantia) } : null,
          bajoPedido: esPedido
            ? {
                proveedorId: b.proveedorId, categoria: b.categoria, urlProveedor: b.url.trim(), tiempoEstimado: b.tiempo,
                costoProveedor: b.costo.trim() ? parseFloat(b.costo.replace(",", ".")) : null,
              }
            : null,
        }),
      });
      const j = await r.json();
      if (!j.success) { setError(j.error ?? "No se pudo agregar la línea"); if (r.status === 409 && enGarantia) onCreada(); return; }
      // Punto 8b: con la línea guardada, se cierra la novedad del repuesto.
      if (avisoAlGuardar) {
        const aviso = await cerrarNovedadesVendidas("tecnicos", [avisoAlGuardar], `Presupuesto de una orden de reparación: "${descripcionLinea}"`);
        if (aviso) setError(aviso);
      }
      setAvisoNovedad(null);
      setB({ ...BORRADOR_VACIO(b.tipo), prioridad: b.prioridad }); setQ("");
      onCreada();
    } catch { setError("Error de red"); }
    finally { setGuardando(false); }
  }

  return (
    <div className="relative z-30 space-y-2.5 rounded-[var(--sg-radius-md)] border border-[var(--sg-lime)]/30 bg-[var(--sg-panel)] p-3">
      <div className="flex flex-wrap items-center gap-1.5">
        {(["Servicio", "Repuesto", "Producto digital"] as TipoLinea[]).map((t) => (
          <button key={t} type="button" onClick={() => cambiarTipo(t)}
            className={`h-7 rounded-full border px-3 text-xs font-semibold transition ${b.tipo === t ? "border-[var(--sg-lime)] bg-[var(--sg-lime)] text-[var(--sg-text-on-accent)]" : "border-[var(--sg-border)] text-[var(--sg-text-secondary)] hover:border-[var(--sg-lime)]/60"}`}>
            {t}
          </button>
        ))}
        {b.tipo === "Repuesto" && (
          <span className="ml-auto flex gap-1 text-[11px]">
            <button type="button" onClick={() => { setModoRepuesto("inventario"); setB(BORRADOR_VACIO("Repuesto")); }} className={modoRepuesto === "inventario" ? "font-bold text-[var(--sg-lime)]" : "text-[var(--sg-text-muted)] hover:text-[var(--sg-text-primary)]"}>Del inventario</button>
            <span className="text-[var(--sg-text-muted)]">·</span>
            <button type="button" onClick={() => { setModoRepuesto("pedido"); setB(BORRADOR_VACIO("Repuesto")); }} className={modoRepuesto === "pedido" ? "font-bold text-[var(--sg-lime)]" : "text-[var(--sg-text-muted)] hover:text-[var(--sg-text-primary)]"}>Bajo pedido</button>
          </span>
        )}
      </div>

      {/* Paso 1: elegir qué se presupuesta */}
      {!elegido && b.tipo === "Repuesto" && modoRepuesto === "inventario" && (
        <BuscadorRepuesto ordenId={ordenId} onElegir={(i) => setB({ ...b, itemId: i.id, itemSku: i.sku, descripcion: i.nombre, precio: i.precioVentaFinal !== null ? String(i.precioVentaFinal) : "", cantidad: "1" })} />
      )}
      {!elegido && b.tipo === "Servicio" && nuevoServicio && (
        <div className="space-y-2 rounded-[var(--sg-radius-sm)] border border-[var(--sg-border)] bg-[var(--sg-card)] p-2.5">
          <p className="text-xs font-semibold text-[var(--sg-text-primary)]">Servicio nuevo en el catálogo</p>
          <div className="grid gap-2 sm:grid-cols-[minmax(0,1fr)_140px]">
            <input autoFocus value={nuevoServicio.nombre} onChange={(e) => setNuevoServicio({ ...nuevoServicio, nombre: e.target.value, error: null })}
              placeholder="Nombre del servicio" className={INPUT} />
            <input value={nuevoServicio.costo} onChange={(e) => setNuevoServicio({ ...nuevoServicio, costo: e.target.value, error: null })}
              inputMode="decimal" placeholder="Costo sugerido" className={`${INPUT} text-right`} />
          </div>
          <p className="text-[10px] text-[var(--sg-text-muted)]">Queda guardado en el catálogo para las próximas órdenes. El precio de esta línea lo ajustas en el paso siguiente.</p>
          {nuevoServicio.error && <p className="text-xs text-[var(--sg-danger)]">{nuevoServicio.error}</p>}
          <div className="flex justify-end gap-2">
            <button type="button" onClick={() => { setNuevoServicio(null); setListaAbierta(true); }} className={BTN_SEC}>Volver</button>
            <button type="button" disabled={nuevoServicio.guardando} onClick={() => void crearServicioCatalogo()} className={BTN_PRI}>
              {nuevoServicio.guardando ? "Guardando…" : "Crear y usar"}
            </button>
          </div>
        </div>
      )}
      {!elegido && b.tipo !== "Repuesto" && !nuevoServicio && (
        <div className="relative" ref={refLista}>
          <input autoFocus value={q} onFocus={() => setListaAbierta(true)} onChange={(e) => { setQ(e.target.value); setListaAbierta(true); }}
            placeholder={b.tipo === "Servicio" ? `Buscar entre ${totalCatalogo || "…"} servicios del catálogo…` : `Buscar entre ${totalCatalogo || "…"} productos digitales…`} className={INPUT} />
          {listaAbierta && (
            <ul className="absolute left-0 right-0 top-full z-[120] mt-1 max-h-72 overflow-auto rounded-[var(--sg-radius-md)] border border-[var(--sg-border)] bg-[var(--sg-bg)] shadow-2xl">
              {b.tipo === "Servicio" && (
                <li className="border-b border-[var(--sg-divider)]">
                  <button type="button" onClick={() => { setListaAbierta(false); setNuevoServicio({ nombre: q.trim(), costo: "", guardando: false, error: null }); }}
                    className="flex w-full px-3 py-2 text-left text-xs font-semibold text-[var(--sg-lime)] hover:bg-[var(--sg-card)]">
                    + Crear servicio nuevo en el catálogo{q.trim() ? `: “${q.trim()}”` : ""}
                  </button>
                </li>
              )}
              {totalCatalogo === 0 && <li className="px-3 py-2 text-xs text-[var(--sg-text-muted)]">Cargando catálogo…</li>}
              {totalCatalogo > 0 && sugerencias.length === 0 && <li className="px-3 py-2 text-xs text-[var(--sg-text-muted)]">Nada coincide con “{q}”.</li>}
              {b.tipo === "Servicio" && (sugerencias as CatServicio[]).map((s) => (
                <li key={s.id}><button type="button" onClick={() => { setListaAbierta(false); setB({ ...b, servicioCatalogoId: s.id, descripcion: s.nombre, precio: s.costoSugerido !== null ? String(s.costoSugerido) : "" }); }} className="flex w-full items-center justify-between gap-3 px-3 py-2 text-left text-sm hover:bg-[var(--sg-card)]">
                  <span className="truncate text-[var(--sg-text-primary)]">{s.nombre}</span>
                  <span className="shrink-0 text-xs text-[var(--sg-lime)]">{s.costoSugerido !== null ? mon(s.costoSugerido) : ""}</span>
                </button></li>
              ))}
              {b.tipo === "Producto digital" && (sugerencias as CatDigital[]).map((d) => (
                <li key={d.id}><button type="button" onClick={() => { setListaAbierta(false); setB({ ...b, productoCatalogoId: d.id, descripcion: [d.marca, d.productoBase].filter(Boolean).join(" "), precio: d.precioVentaCatalogo !== null ? String(d.precioVentaCatalogo) : "", cantidad: "1" }); }} className="flex w-full items-center justify-between gap-3 px-3 py-2 text-left text-sm hover:bg-[var(--sg-card)]">
                  <span className="truncate text-[var(--sg-text-primary)]">{[d.marca, d.productoBase].filter(Boolean).join(" ")}</span>
                  <span className="shrink-0 text-xs text-[var(--sg-lime)]">{d.precioVentaCatalogo !== null ? mon(d.precioVentaCatalogo) : ""}</span>
                </button></li>
              ))}
              {sugerencias.length > 0 && (
                <li className="border-t border-[var(--sg-divider)] px-3 py-1.5 text-[10px] text-[var(--sg-text-muted)]">
                  Mostrando {sugerencias.length} de {totalCatalogo}{sugerencias.length < totalCatalogo ? " — escribe para filtrar" : ""}
                </li>
              )}
            </ul>
          )}
        </div>
      )}

      {/* Paso 2: ajustar descripción, cantidad y precio */}
      {elegido && (
        <div className="grid gap-2 sm:grid-cols-[minmax(0,1fr)_80px_110px]">
          <div>
            <input value={b.descripcion} onChange={(e) => setB({ ...b, descripcion: e.target.value })} placeholder={esPedido ? "Repuesto a pedir (ej. Pantalla 15.6 FHD 30 pines)" : "Descripción"} className={INPUT} />
            {b.itemSku && <p className="mt-0.5 text-[10px] text-[var(--sg-text-muted)]">Inventario: {b.itemSku} — solo referencia, NO se reserva todavía</p>}
          </div>
          <input value={b.cantidad} disabled={cantidadFija} onChange={(e) => setB({ ...b, cantidad: e.target.value.replace(/\D/g, "") })} inputMode="numeric" placeholder="Cant." className={`${INPUT} text-right`} title={cantidadFija ? "Va de a una unidad por línea" : ""} />
          <input value={enGarantia ? "0" : b.precio} disabled={enGarantia} onChange={(e) => setB({ ...b, precio: e.target.value })} inputMode="decimal" placeholder="Precio c/IVA" className={`${INPUT} text-right`} title={enGarantia ? "En garantía: $0 al cliente" : ""} />
        </div>
      )}
      {elegido && admiteGarantia && (
        <div className="flex flex-wrap items-center gap-2">
          <button type="button" onClick={() => setB({ ...b, garantia: !b.garantia, alternativaDe: "" })} aria-pressed={b.garantia}
            className={`h-7 rounded-full border px-3 text-xs font-semibold transition ${b.garantia ? "border-[var(--sg-info)] bg-[var(--sg-info-soft)] text-[var(--sg-info)]" : "border-[var(--sg-border)] text-[var(--sg-text-secondary)] hover:border-[var(--sg-info)]/60"}`}>
            {b.garantia ? "✓ " : ""}Garantía SUPER GEEK
          </button>
          {b.garantia && (
            <>
              <ElegirOrigenGarantia ordenId={ordenId} valor={b.origenGarantia} onCambio={(v) => setB({ ...b, origenGarantia: v })} />
              <input autoFocus value={b.motivoGarantia} onChange={(e) => setB({ ...b, motivoGarantia: e.target.value })} maxLength={300}
                placeholder="Motivo (ej. la batería no carga)" className={`${INPUT} min-w-[220px] flex-1 animate-[sg-entrada_180ms_ease-out]`} />
            </>
          )}
        </div>
      )}

      {/* Bajo pedido: se vuelve la opción elegida de una Operación Comercial */}
      {esPedido && (
        <div className="space-y-2 rounded-[var(--sg-radius-sm)] border border-[var(--sg-border)] bg-[var(--sg-card)] p-2.5">
          <div className="grid gap-2 sm:grid-cols-3">
            <select value={b.proveedorId} onChange={(e) => setB({ ...b, proveedorId: e.target.value })} className={INPUT}>
              <option value="">{opcionesPedido ? "Proveedor…" : "Cargando proveedores…"}</option>
              {opcionesPedido?.proveedores.map((p) => <option key={p.id} value={p.id}>{p.nombre}</option>)}
            </select>
            <select value={b.categoria} onChange={(e) => setB({ ...b, categoria: e.target.value })} className={INPUT}>
              {(opcionesPedido?.categorias ?? ["Repuesto"]).map((c) => <option key={c} value={c}>{c}</option>)}
            </select>
            <select value={b.tiempo} onChange={(e) => setB({ ...b, tiempo: e.target.value })} className={INPUT}>
              <option value="">Tiempo estimado…</option>
              {opcionesPedido?.tiempos.map((t) => <option key={t} value={t}>{t}</option>)}
            </select>
          </div>
          <div className="grid gap-2 sm:grid-cols-[minmax(0,1fr)_140px]">
            <input value={b.url} onChange={(e) => setB({ ...b, url: e.target.value })} placeholder="URL del repuesto (opcional)" className={INPUT} />
            <input value={b.costo} onChange={(e) => setB({ ...b, costo: e.target.value })} inputMode="decimal" placeholder="Costo proveedor *" className={`${INPUT} text-right`} />
          </div>
          <p className="text-[10px] text-[var(--sg-text-muted)]">
            Se crea una cotización en Operaciones Comerciales vinculada a esta orden. Proveedor, URL y costo son internos: el
            cliente solo ve la descripción y el precio. El SKU nace cuando se le pide al proveedor.
          </p>
        </div>
      )}

      {elegido && (
        <CamposCliente prioridad={b.prioridad} nota={b.notaCliente} alternativaDe={b.alternativaDe} propuestas={propuestas}
          mostrarAlternativa={!enGarantia} onCambio={(c) => setB({ ...b, ...c })} />
      )}

      {b.tipo === "Repuesto" && b.itemId ? (
        <AvisoNovedadVenta key={b.itemId} modulo="tecnicos" itemId={b.itemId} onEstado={setAvisoNovedad} />
      ) : null}
      {error && <p className="text-xs text-[var(--sg-danger)]">{error}</p>}
      <div className="flex justify-end gap-2">
        <button type="button" onClick={onCancelar} className={BTN_SEC}>Cerrar</button>
        {elegido && (
          <>
            <button type="button" onClick={() => { setB(BORRADOR_VACIO(b.tipo)); setAvisoNovedad(null); }} className={BTN_SEC}>Cambiar</button>
            <button type="button" onClick={guardar} disabled={guardando || (enGarantia && !b.origenGarantia) || (b.tipo === "Repuesto" && Boolean(b.itemId) && avisoNovedad?.pendiente !== false)} className={BTN_PRI}>{guardando ? "Agregando…" : enGarantia ? (esAdmin ? "Agregar en garantía" : "Proponer garantía") : "Agregar al presupuesto"}</button>
          </>
        )}
      </div>
    </div>
  );
}

// ─── Tarjeta ─────────────────────────────────────────────────────────────────

/**
 * Punto 10C-1: ¿se ofrece "Pedido aparte"? Repuesto bajo pedido aprobado, sin
 * garantía, con su compra viva y sin entregar. El servidor lo vuelve a revisar
 * (orden cerrada o con documento, etc.).
 */
function puedePedidoAparte(l: LineaPresupuesto, claveCompra: string | undefined): boolean {
  return l.tipo === "Repuesto" && l.bajoPedido && (l.estado === "Aprobada" || l.estado === "Cargada")
    && !l.garantia && !l.pedidoId && !!claveCompra && claveCompra !== "cancelado" && claveCompra !== "entregado";
}

export function PresupuestoCard({
  ordenId, onCargado, refrescar = 0, productosDigitales = [], esAdmin = false, onProductoDigitalCambiado, onActividad, onResumen, onEnviado,
}: {
  ordenId: string;
  onCargado: () => void | Promise<void>;
  /** Sube cada vez que la orden se relee: el presupuesto se pone al día con
   *  lo que cambió fuera de él (p. ej. un cargo que alguien borró en Airtable). */
  refrescar?: number;
  /** Productos digitales ya asignados a la orden (de la orden, no del
   *  presupuesto): su entrega —credenciales, PDF, portal— se muestra en la
   *  línea aprobada que los cargó. */
  productosDigitales?: ProductoDigitalEntrega[];
  /** Solo el admin puede borrar el PDF generado de un producto digital. */
  esAdmin?: boolean;
  /** Se generó o borró el PDF de un producto digital: releer la orden. */
  onProductoDigitalCambiado?: () => void | Promise<void>;
  /** Rediseño R3: se anotó algo en la Actividad (avance de un trabajo). */
  onActividad?: () => void;
  /** Rediseño R1: resumen para la barra de etapas de la cabecera (sin otra consulta). */
  onResumen?: (r: ResumenPresupuesto) => void;
  /** Rediseño R1: se copió el enlace o se abrió WhatsApp («Presupuesto enviado»). */
  onEnviado?: (iso: string) => void;
}) {
  const [lineas, setLineas] = useState<LineaPresupuesto[]>([]);
  const [pedidos, setPedidos] = useState<Record<string, InfoPedido>>({});
  // Fase 2: situación de la compra de cada repuesto bajo pedido (por línea).
  const [compras, setCompras] = useState<Record<string, { codigo: string; sku: string | null; texto: string; tono: string; clave?: string }>>({});
  // Rediseño R2: avance de cada trabajo aprobado. R9: SKU del artículo.
  const [trabajos, setTrabajos] = useState<Record<string, TrabajoVisible>>({});
  const [skus, setSkus] = useState<Record<string, string>>({});
  // Punto 5B-2: Staff y Administradores compran la licencia desde la línea.
  const [puedeComprar, setPuedeComprar] = useState(false);
  const [puedeVerSolicitudes, setPuedeVerSolicitudes] = useState(false);
  const [reversas, setReversas] = useState<Record<string, ReversasLinea>>({});
  const [proveedores, setProveedores] = useState<Record<string, string>>({});
  // Punto 10C-1: línea que se está pasando a pedido aparte.
  const [aparte, setAparte] = useState<string | null>(null);
  const [revirtiendo, setRevirtiendo] = useState<{ lineaId: string; accion: AccionReversa | AccionRetiro; motivo: string } | null>(null);
  // Garantía SUPER GEEK (punto 20): motivo que se está escribiendo para una línea.
  const [garantiaEdit, setGarantiaEdit] = useState<{ lineaId: string; motivo: string; origen: string } | null>(null);
  const [inicialForm, setInicialForm] = useState<Borrador | null>(null);
  const [avisoDinero, setAvisoDinero] = useState(false);
  const [verHistorial, setVerHistorial] = useState<string | null>(null);
  const [estado, setEstado] = useState<EstadoPresupuesto>("sin_presupuesto");
  const [totales, setTotales] = useState<Totales | null>(null);
  const [cargosSueltos, setCargosSueltos] = useState<{ servicios: number; repuestos: number; digitales: number; total: number } | null>(null);
  const [cargando, setCargando] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [agregando, setAgregando] = useState(false);
  const [seleccion, setSeleccion] = useState<Set<string>>(new Set());
  const [ocupado, setOcupado] = useState<string | null>(null);
  const [vinculando, setVinculando] = useState<string | null>(null);
  // Punto 8b: artículo elegido para vincular, esperando la aclaración si tiene novedad.
  const [vinculoElegido, setVinculoElegido] = useState<{ lineaId: string; itemId: string; nombre: string } | null>(null);
  const [avisoVinculo, setAvisoVinculo] = useState<EstadoAvisoNovedad | null>(null);

  // Sin novedades que aclarar, se vincula de una vez (como antes: un solo clic).
  useEffect(() => {
    if (!vinculoElegido || !avisoVinculo || avisoVinculo.pendiente || avisoVinculo.cierres.length || ocupado) return;
    const linea = lineas.find((x) => x.id === vinculoElegido.lineaId);
    if (linea) void confirmarVinculo(linea);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [avisoVinculo, vinculoElegido]);

  async function confirmarVinculo(l: LineaPresupuesto) {
    if (!vinculoElegido || avisoVinculo?.pendiente !== false) return;
    setOcupado(l.id); setError(null);
    try {
      const r = await fetch(`/api/tecnicos/ordenes/${encodeURIComponent(ordenId)}/presupuesto/${encodeURIComponent(l.id)}`, {
        method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ itemId: vinculoElegido.itemId }),
      });
      const j = await r.json();
      if (!j.success) setError(j.error ?? "No se pudo vincular el artículo");
      else {
        const aviso = await cerrarNovedadesVendidas("tecnicos", [avisoVinculo], `Presupuesto de una orden de reparación: "${l.descripcion}"`);
        if (aviso) setError(aviso);
        setVinculoElegido(null); setAvisoVinculo(null); setVinculando(null);
      }
      await recargar();
    } catch { setError("Error de red"); }
    finally { setOcupado(null); }
  }
  // Rediseño R1: la cabecera muestra «Aprobado 6 nov · En trabajo 2 de 3 hechos · Qué sigue».
  const [cargado, setCargado] = useState(false);
  useEffect(() => {
    if (!cargado || !onResumen) return;
    const aprobadas = lineas.filter((l) => l.estado === "Aprobada" || l.estado === "Cargada");
    const fechas = aprobadas.map((l) => l.fechaAprobacion).filter(Boolean).sort();
    const vis = Object.values(trabajos);
    onResumen({
      lineas: lineas.filter((l) => l.estado !== "Rechazada").length,
      aprobadas: aprobadas.length,
      fechaAprobacion: fechas[0] ?? null,
      trabajos: resumenTrabajos(vis),
      esperaRepuesto: vis.some((v) => v.estado === "En espera" && v.motivo === "Repuesto"),
      esperaPago: vis.some((v) => v.estado === "En espera" && v.motivo === "Pago del cliente"),
    });
  }, [cargado, lineas, trabajos, onResumen]);
  const [resultados, setResultados] = useState<Resultado[] | null>(null);
  const [detalle, setDetalle] = useState<{ lineaId: string; prioridad: Prioridad; notaCliente: string; alternativaDe: string } | null>(null);
  const montado = useRef(true);
  useEffect(() => { montado.current = true; return () => { montado.current = false; }; }, []);

  const recargar = useCallback(async () => {
    try {
      const r = await fetch(`/api/tecnicos/ordenes/${encodeURIComponent(ordenId)}/presupuesto`);
      const j = await r.json();
      if (!montado.current) return;
      if (!j.success) { setError(j.error ?? "No se pudo cargar el presupuesto"); return; }
      setLineas(j.data.lineas); setPedidos(j.data.pedidos ?? {}); setCompras(j.data.compras ?? {}); setTrabajos(j.data.trabajos ?? {}); setSkus(j.data.skus ?? {}); setPuedeComprar(j.data.puedeComprar === true); setPuedeVerSolicitudes(j.data.puedeVerSolicitudes === true); setReversas(j.data.reversas ?? {}); setProveedores(j.data.proveedores ?? {}); setEstado(j.data.estado); setTotales(j.data.totales); setCargosSueltos(j.data.cargosSinPresupuesto ?? null); setError(null); setCargado(true);
      setSeleccion((prev) => new Set([...prev].filter((id) => (j.data.lineas as LineaPresupuesto[]).some((l) => l.id === id && seleccionableParaCarga(l)))));
    } catch { if (montado.current) setError("Error de red al cargar el presupuesto"); }
    finally { if (montado.current) setCargando(false); }
  }, [ordenId]);

  useEffect(() => { void recargar(); }, [recargar, refrescar]);

  const digitalesPorId = useMemo(() => new Map(productosDigitales.map((p) => [p.id, p])), [productosDigitales]);
  // Productos digitales de la orden que ninguna línea cargó (cargados por fuera
  // del presupuesto): su entrega no puede perderse, se muestran aparte.
  const digitalesSinLinea = useMemo(
    () => productosDigitales.filter((p) => !lineas.some((l) => l.cargoProductoDigitalId === p.id)),
    [productosDigitales, lineas]
  );

  const seleccionables = lineas.filter(seleccionableParaCarga);
  // Letra por grupo de alternativas (solo grupos con 2+ líneas).
  const letraGrupo = useMemo(() => {
    const cuenta = new Map<string, number>();
    for (const l of lineas) if (l.grupoAlternativas) cuenta.set(l.grupoAlternativas, (cuenta.get(l.grupoAlternativas) ?? 0) + 1);
    const out = new Map<string, string>();
    for (const l of lineas) if (l.grupoAlternativas && (cuenta.get(l.grupoAlternativas) ?? 0) > 1 && !out.has(l.grupoAlternativas)) out.set(l.grupoAlternativas, String.fromCharCode(65 + out.size));
    return out;
  }, [lineas]);
  const propuestasSel = [...seleccion].filter((id) => lineas.find((l) => l.id === id)?.estado === "Propuesta");

  function alternar(id: string) {
    setSeleccion((s) => { const n = new Set(s); if (n.has(id)) n.delete(id); else n.add(id); return n; });
  }

  async function accionLinea(l: LineaPresupuesto, metodo: "PATCH" | "DELETE", body?: object) {
    setOcupado(l.id); setError(null);
    try {
      const r = await fetch(`/api/tecnicos/ordenes/${encodeURIComponent(ordenId)}/presupuesto/${encodeURIComponent(l.id)}`, {
        method: metodo, headers: { "Content-Type": "application/json" }, body: body ? JSON.stringify(body) : undefined,
      });
      const j = await r.json();
      if (!j.success) setError(j.error ?? "No se pudo actualizar la línea");
      await recargar();
    } catch { setError("Error de red"); }
    finally { setOcupado(null); }
  }

  async function confirmarReversa() {
    if (!revirtiendo) return;
    const l = lineas.find((x) => x.id === revirtiendo.lineaId);
    if (!l) return;
    const { accion, motivo } = revirtiendo;
    setOcupado(l.id); setError(null);
    try {
      const r = await fetch(`/api/tecnicos/ordenes/${encodeURIComponent(ordenId)}/presupuesto/${encodeURIComponent(l.id)}`, {
        method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ accion, motivo }),
      });
      const j = await r.json();
      if (!j.success) { setError(j.error ?? "No se pudo completar"); return; }
      setRevirtiendo(null);
      setAvisoDinero(true);
      if (accion === "recotizar") {
        // Propuesta nueva con los mismos datos, para cambiar proveedor, costo
        // o precio y volver a pedirle aprobación al cliente.
        setInicialForm({
          ...BORRADOR_VACIO("Repuesto"),
          descripcion: l.descripcion, precio: String(l.precioUnitario),
          proveedorId: l.proveedorId ?? "", categoria: l.categoria || "Repuesto",
          costo: l.costoProveedor !== null ? String(l.costoProveedor) : "", url: l.urlProveedor, tiempo: l.tiempoEstimado,
          prioridad: normalizarPrioridad(l.prioridad), notaCliente: l.notaCliente ?? "",
        });
        setAgregando(true);
      }
      await recargar();
      await onCargado();
    } catch { setError("Error de red"); }
    finally { setOcupado(null); }
  }

  async function rechazarSeleccion() {
    for (const id of propuestasSel) {
      const l = lineas.find((x) => x.id === id);
      if (l) await accionLinea(l, "PATCH", { accion: "rechazar" });
    }
    setSeleccion(new Set());
  }

  // "Aprobado en tienda" / "Reintentar carga" cargan directo: el botón ya es la confirmación. El
  // resultado (qué se cargó y qué quedó pendiente) se muestra debajo.
  async function cargarAprobadas(ids: string[]) {
    const pendientes = ids.filter((id) => lineas.some((l) => l.id === id && seleccionableParaCarga(l)));
    if (pendientes.length === 0) return;
    setOcupado("carga"); setError(null); setResultados(null);
    try {
      const r = await fetch(`/api/tecnicos/ordenes/${encodeURIComponent(ordenId)}/presupuesto/cargar`, {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ lineaIds: pendientes, confirmar: true }),
      });
      const j = await r.json();
      if (!j.success) { setError(j.error ?? "No se pudo cargar el presupuesto"); return; }
      setResultados(j.data.resultados);
      setSeleccion(new Set());
      await recargar();
      await onCargado();
    } catch { setError("Error de red"); }
    finally { setOcupado(null); }
  }

  // Aprobadas que no se pudieron cargar. Un repuesto bajo pedido con su
  // solicitud de compra (o su operación vieja) NO cuenta: lo compra Logística.
  const aprobadasPendientes = seleccionables.filter((l) => l.estado === "Aprobada");

  return (
    <section className="relative isolate z-20 space-y-3 overflow-visible rounded-[var(--sg-radius-md)] border border-[var(--sg-border)] bg-[var(--sg-card)] px-4 py-4 shadow-[var(--sg-shadow-card)]">
      {/* Rediseño R1 (tablero 1): «Trabajos», compacto, sin párrafo de explicación. */}
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2 border-b border-[var(--sg-divider)] pb-2.5">
        <h2 className="text-sm font-bold text-[var(--sg-text-primary)]">Trabajos</h2>
        {/* El avance general ya está en las etapas de la cabecera; aquí solo lo que no se ve allí. */}
        {estado === "rechazado" && <span className="text-xs font-semibold text-[var(--sg-danger)]">{PRESUPUESTO_TEXTO[estado]}</span>}
        {totales && (totales.propuesto > 0 || totales.aprobado > 0) && (
          <span className="flex flex-wrap items-center gap-x-2.5 text-xs text-[var(--sg-text-secondary)]">
            {totales.propuesto > 0 && <span>Propuesto <b className="tabular-nums text-[var(--sg-text-primary)]">{mon(totales.propuesto)}</b></span>}
            {totales.aprobado > 0 && <span>Aprobado <b className="tabular-nums text-[var(--sg-success)]">{mon(totales.aprobado)}</b></span>}
            {totales.pendienteDeCargar > 0 && <span className="text-[11px] text-[var(--sg-warning)]" title="Ya suma a la Cuenta. La factura o el recibo esperan a que exista el artículo.">{mon(totales.pendienteDeCargar)} sin artículo · no facturable aún</span>}
          </span>
        )}
        <div className="ml-auto flex items-center gap-2">
          {lineas.some((l) => l.garantia === "Confirmada" && l.estado === "Cargada") && (
            <span className="self-center whitespace-nowrap text-[11px] text-[var(--sg-text-muted)]" title="Constancia NO tributaria de lo entregado en garantía, con su nueva garantía">
              Entrega en garantía:{" "}
              <Link href={`/tecnicos/ordenes/${encodeURIComponent(ordenId)}/garantia/imprimir`} className="text-[var(--sg-lime)] hover:underline">Ticket</Link>
              {" · "}
              <a href={`/api/tecnicos/ordenes/${encodeURIComponent(ordenId)}/garantia/pdf`} target="_blank" rel="noopener noreferrer" className="text-[var(--sg-lime)] hover:underline">PDF</a>
            </span>
          )}
          {!cargando && <EnlaceCliente ordenId={ordenId} hayLineas={lineas.length > 0} onEnviado={onEnviado} />}
          {!agregando && (
            <button type="button" onClick={() => setAgregando(true)} className={BTN_SM_SEC} title="Proponer un servicio, repuesto o producto digital. No aparta repuestos ni cambia la Cuenta hasta que el cliente aprueba.">
              + Línea
            </button>
          )}
        </div>
      </div>

      {!cargando && cargosSueltos && cargosSueltos.total > 0 && (
        <p className="rounded-[var(--sg-radius-sm)] border border-[var(--sg-border)] bg-[var(--sg-panel)] px-3 py-2 text-[11px] text-[var(--sg-text-muted)]">
          La orden además tiene {[
            cargosSueltos.servicios ? `${cargosSueltos.servicios} servicio(s)` : "",
            cargosSueltos.repuestos ? `${cargosSueltos.repuestos} repuesto(s)` : "",
            cargosSueltos.digitales ? `${cargosSueltos.digitales} producto(s) digital(es)` : "",
          ].filter(Boolean).join(", ")} cargados por fuera del presupuesto. Suman a la Cuenta; para quitarlos, el administrador
          debe pasarlos al presupuesto.
        </p>
      )}

      {!cargando && digitalesSinLinea.length > 0 && (
        <div className="space-y-1.5 rounded-[var(--sg-radius-sm)] border border-[var(--sg-border)] bg-[var(--sg-panel)] px-3 py-2">
          <p className="text-[11px] font-semibold uppercase tracking-wide text-[var(--sg-text-muted)]">Productos digitales sin línea</p>
          {digitalesSinLinea.map((p) => (
            <div key={p.id}>
              <p className="text-xs font-semibold text-[var(--sg-text-primary)]">{p.softwareProducto}</p>
              <EntregaProductoDigital producto={p} esAdmin={esAdmin} onPdfCambiado={onProductoDigitalCambiado} />
            </div>
          ))}
        </div>
      )}

      {aparte && (
        <PedidoAparteDialog
          ordenId={ordenId}
          lineaId={aparte}
          onCerrar={() => setAparte(null)}
          onListo={async () => { await recargar(); await onCargado(); }}
        />
      )}

      {agregando && (
        <FormLinea
          key={inicialForm ? "recotizar" : "nueva"}
          ordenId={ordenId}
          esAdmin={esAdmin}
          inicial={inicialForm}
          propuestas={lineas.filter((x) => x.estado === "Propuesta")}
          onCreada={() => { setInicialForm(null); void recargar(); }}
          onCancelar={() => { setAgregando(false); setInicialForm(null); }}
        />
      )}

      {avisoDinero && (
        <div className="flex items-start justify-between gap-3 rounded-[var(--sg-radius-sm)] border border-[var(--sg-info)]/40 bg-[var(--sg-info-soft)] px-3 py-2 text-xs text-[var(--sg-text-secondary)]">
          <span>
            Si el cliente ya había abonado, ese dinero <strong>queda a favor en la orden</strong>: se aplica a la alternativa que
            apruebe o, si se le devuelve, se anula el abono en la tarjeta Abonos. El panel de cobros lo marca en “Abonos de más”
            mientras tanto.
          </span>
          <button type="button" onClick={() => setAvisoDinero(false)} className="shrink-0 text-[var(--sg-text-muted)] hover:text-[var(--sg-text-primary)]">✕</button>
        </div>
      )}

      {error && <p className="rounded-[var(--sg-radius-sm)] border border-[var(--sg-danger)]/40 bg-[var(--sg-danger-soft)] px-3 py-2 text-xs text-[var(--sg-danger)]">{error}</p>}

      {cargando ? (
        <p className="text-sm text-[var(--sg-text-muted)]">Cargando presupuesto…</p>
      ) : lineas.length === 0 ? (
        !agregando && (
          <p className="rounded-[var(--sg-radius-md)] border border-dashed border-[var(--sg-border)] bg-[var(--sg-panel)] px-3 py-2 text-xs text-[var(--sg-text-muted)]">
            Sin trabajos todavía.
          </p>
        )
      ) : (
        <div className="overflow-x-auto rounded-[var(--sg-radius-md)] border border-[var(--sg-border)]">
          <table className="w-full min-w-[640px] text-sm">
            <thead>
              <tr className="border-b border-[var(--sg-border)] bg-[var(--sg-panel)] text-[10px] uppercase tracking-wider text-[var(--sg-text-muted)]">
                <th className="w-8 px-2 py-1.5"></th>
                <th className="px-2 py-1.5 text-left">Línea</th>
                <th className="px-2 py-1.5 text-right">Cant.</th>
                <th className="px-2 py-1.5 text-right">P. unit.</th>
                <th className="px-2 py-1.5 text-right">Subtotal</th>
                <th className="px-2 py-1.5 text-left">Estado</th>
                <th className="px-2 py-1.5"></th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[var(--sg-divider)]">
              {lineas.map((l) => {
                const puedeSel = seleccionableParaCarga(l);
                const decision = avisoDecisionLinea(l);
                return (
                  <tr key={l.id} className={l.estado === "Rechazada" ? "opacity-55" : ""}>
                    <td className="px-2 py-1.5 align-top">
                      {puedeSel && <input type="checkbox" checked={seleccion.has(l.id)} onChange={() => alternar(l.id)} className="mt-1 accent-[#D7FF4F]" aria-label={`Seleccionar ${l.descripcion}`} />}
                    </td>
                    <td className="px-2 py-1.5 align-top">
                      <span className="block text-[var(--sg-text-primary)]">
                        <InsigniaPrioridad p={l.prioridad} />
                        {l.grupoAlternativas && letraGrupo.get(l.grupoAlternativas) && (
                          <span title="El cliente elige solo una de las alternativas" className="mr-1 inline-block rounded-full border border-[var(--sg-border)] px-1.5 py-px text-[9px] font-bold uppercase tracking-wide text-[var(--sg-text-secondary)]">Alt. {letraGrupo.get(l.grupoAlternativas)}</span>
                        )}
                        {l.descripcion}
                      </span>
                      {l.notaCliente && <span className="block text-[11px] italic text-[var(--sg-text-secondary)]">“{l.notaCliente}”</span>}
                      {l.garantia && (
                        <span className="mt-0.5 block text-[11px] leading-snug">
                          <span className={`inline-flex whitespace-nowrap rounded-full border px-2 py-0.5 text-[10px] font-semibold ${l.garantia === "Confirmada" ? "border-[var(--sg-info)]/50 bg-[var(--sg-info-soft)] text-[var(--sg-info)]" : TONO_BADGE.aviso}`}>
                            {l.garantia === "Confirmada" ? `Garantía SUPER GEEK${l.garantiaEntregada ? " · entregada" : ""}` : "Garantía · falta confirmar (admin)"}
                          </span>
                          {l.garantiaCortesia && <span className={`ml-1 inline-flex whitespace-nowrap rounded-full border px-2 py-0.5 text-[10px] font-semibold ${TONO_BADGE.aviso}`} title={l.garantiaVence ? `La garantía original venció el ${fechaCorta(l.garantiaVence)}` : "Sin documento original"}>Cortesía</span>}
                          {l.motivoGarantia && <span className="ml-1 text-[var(--sg-text-muted)]">{l.motivoGarantia}</span>}
                          {l.garantiaDe && <span className="block text-[var(--sg-text-muted)]">De: {l.garantiaDe}</span>}
                          {l.tipo === "Repuesto" && l.estado !== "Rechazada" && (
                            l.piezaRetiradaSku
                              ? <span className="block text-[var(--sg-text-muted)]">Pieza retirada: reclamo al proveedor · <Link href="/shipping-v2/novedades" className="text-[var(--sg-lime)] hover:underline" title="Sigue el reclamo en Novedades">{l.piezaRetiradaSku}</Link></span>
                              : (
                                <label className="mt-0.5 flex items-center gap-1.5 text-[var(--sg-text-muted)]">
                                  Pieza retirada:
                                  <select value={l.piezaRetirada ?? ""} disabled={ocupado === l.id}
                                    onChange={(e) => void accionLinea(l, "PATCH", { accion: "pieza-retirada", destino: e.target.value })}
                                    className={`rounded border px-1.5 py-0.5 text-[11px] ${l.piezaRetirada ? "border-[var(--sg-border)] bg-[var(--sg-panel)] text-[var(--sg-text-primary)]" : "border-[var(--sg-warning)] bg-[var(--sg-warning-soft)] text-[var(--sg-warning)]"}`}>
                                    <option value="">elegir…</option>
                                    {PIEZAS_RETIRADAS.map((p) => <option key={p} value={p}>{p}</option>)}
                                  </select>
                                </label>
                              )
                          )}
                        </span>
                      )}
                      {garantiaEdit?.lineaId === l.id && (
                        <div className="mt-1.5 flex flex-wrap gap-2 animate-[sg-entrada_180ms_ease-out]">
                          <ElegirOrigenGarantia ordenId={ordenId} valor={garantiaEdit.origen} onCambio={(v) => setGarantiaEdit({ ...garantiaEdit, origen: v })} />
                          <input autoFocus value={garantiaEdit.motivo} maxLength={300} onChange={(e) => setGarantiaEdit({ ...garantiaEdit, motivo: e.target.value })}
                            placeholder="Motivo de la garantía" className={`${INPUT} min-w-[200px] flex-1`} />
                          <button type="button" onClick={() => setGarantiaEdit(null)} className={BTN_SEC}>Volver</button>
                          <button type="button" disabled={ocupado === l.id || !garantiaEdit.origen} className={BTN_PRI}
                            onClick={() => { const { motivo, origen } = garantiaEdit; setGarantiaEdit(null); void accionLinea(l, "PATCH", { accion: "garantia", motivo, origenClave: claveOrigen(origen) }).then(() => onCargado()); }}>
                            {esAdmin ? "Dar en garantía ($0)" : "Proponer garantía"}
                          </button>
                        </div>
                      )}
                      {detalle?.lineaId === l.id && (
                        <div className="mt-1.5 space-y-1.5">
                          <CamposCliente prioridad={detalle.prioridad} nota={detalle.notaCliente} alternativaDe={detalle.alternativaDe}
                            propuestas={lineas.filter((x) => x.estado === "Propuesta" && x.id !== l.id)}
                            onCambio={(c) => setDetalle({ ...detalle, ...c })} />
                          <div className="flex justify-end gap-2">
                            {l.grupoAlternativas && <button type="button" onClick={() => { void accionLinea(l, "PATCH", { accion: "detalle", quitarAlternativa: true }); setDetalle(null); }} className={BTN_SEC}>Quitar de alternativas</button>}
                            <button type="button" onClick={() => setDetalle(null)} className={BTN_SEC}>Cancelar</button>
                            <button type="button" disabled={ocupado === l.id} onClick={() => { void accionLinea(l, "PATCH", { accion: "detalle", prioridad: detalle.prioridad, notaCliente: detalle.notaCliente, alternativaDe: detalle.alternativaDe || null }); setDetalle(null); }} className={BTN_PRI}>Guardar</button>
                          </div>
                        </div>
                      )}
                      {(() => {
                        const p = l.operacionId ? pedidos[l.operacionId] : undefined;
                        if (l.bajoPedido && !l.operacionId) {
                          return (
                            <span className="block text-[11px] leading-snug">
                              <span className="uppercase tracking-wide text-[10px] text-[var(--sg-text-muted)]">Repuesto · bajo pedido</span>
                              <span className="block text-[var(--sg-text-muted)]">
                                {(l.proveedorId && proveedores[l.proveedorId]) || "Sin proveedor"}{l.tiempoEstimado ? ` · ${l.tiempoEstimado}` : ""}
                                {l.costoProveedor !== null ? ` · costo ${mon(l.costoProveedor)}` : ""}
                                {l.urlProveedor && <> {" · "}<a href={l.urlProveedor} target="_blank" rel="noopener noreferrer" className="text-[var(--sg-lime)] hover:underline">ver repuesto</a></>}
                              </span>
                              {l.estado === "Propuesta" && <span className="block text-[var(--sg-text-muted)]">Solo presupuesto: pasa a Compras cuando el cliente apruebe.</span>}
                              {compras[l.id] && l.estado !== "Rechazada" && (
                                <span className={`mt-0.5 inline-flex whitespace-nowrap rounded-full border px-2 py-0.5 text-[10.5px] font-semibold ${CHIP_COMPRA[compras[l.id].tono] ?? CHIP_COMPRA.neutro}`} title={`${compras[l.id].codigo} · lo compra Logística`}>
                                  {compras[l.id].texto}
                                </span>
                              )}
                            </span>
                          );
                        }
                        if (!l.operacionId) {
                          return (
                            <span className="flex flex-wrap items-center gap-1.5">
                              <span className="text-[10px] uppercase tracking-wide text-[var(--sg-text-muted)]">
                                {l.tipo}{l.tipo === "Repuesto" ? (l.itemId ? " · del inventario" : " · por conseguir") : ""}
                              </span>
                              {skus[l.id] && (
                                <CopyableSKU sku={skus[l.id]} className="rounded-md border border-[#4A4A45] bg-[#151613] px-1.5 py-px font-mono text-[10.5px] font-semibold text-[var(--sg-text-primary)] transition hover:border-[var(--sg-lime)] hover:text-[var(--sg-lime)]" />
                              )}
                            </span>
                          );
                        }
                        const fase = p ? fasePedido(p) : null;
                        return (
                          <span className="block text-[11px] leading-snug">
                            <span className="uppercase tracking-wide text-[10px] text-[var(--sg-text-muted)]">Repuesto · bajo pedido</span>
                            {p && (
                              <span className="block text-[var(--sg-text-muted)]">
                                {p.proveedorNombre || "Sin proveedor"}{p.tiempoEstimado ? ` · ${p.tiempoEstimado}` : ""}
                                {p.costoProveedor !== null ? ` · costo ${mon(p.costoProveedor)}` : ""}
                                {" · "}<Link href={`/operaciones/${encodeURIComponent(p.operacionId)}`} className="text-[var(--sg-lime)] hover:underline">{p.codigo}</Link>
                                {p.urlProveedor && <> {" · "}<a href={p.urlProveedor} target="_blank" rel="noopener noreferrer" className="text-[var(--sg-lime)] hover:underline">ver repuesto</a></>}
                              </span>
                            )}
                            {fase && (
                              <span className={`block font-semibold ${FASE_PEDIDO[fase].clase}`}>
                                {FASE_PEDIDO[fase].texto}
                                {p?.item && <> · <span className="font-mono">{p.item.sku}</span></>}
                                {fase === "en_camino" && <> · <Link href="/shipping-v2/recepcion" className="underline">márcalo Recibido al llegar</Link></>}
                              </span>
                            )}
                          </span>
                        );
                      })()}
                      {l.solicitudId && (
                        <span className="mt-0.5 block text-[11px]">
                          {puedeVerSolicitudes ? (
                            <Link href={enlaceSolicitudCompra(l.solicitudId)} prefetch={false} className="text-[var(--sg-lime)] hover:underline">
                              {compras[l.id]?.codigo ? `Solicitud ${compras[l.id].codigo}` : "Ver solicitud de compra"}
                            </Link>
                          ) : <span className="text-[var(--sg-text-muted)]">{compras[l.id]?.codigo || "Solicitud de compra registrada"}</span>}
                        </span>
                      )}
                      {decision && (
                        <span className={`mt-0.5 block text-[11px] font-semibold ${decision.tono === "exito" ? "text-[var(--sg-success)]" : decision.tono === "peligro" ? "text-[var(--sg-danger)]" : "text-[var(--sg-text-muted)]"}`}>
                          {decision.texto}
                          {decision.fecha ? ` · ${fechaCortaEc(decision.fecha)}` : ""}
                        </span>
                      )}
                      {l.notaCarga && l.estado === "Aprobada" && !(l.operacionId && l.notaCarga.startsWith("Esperando pedido")) && <span className="mt-0.5 block text-[11px] text-[var(--sg-warning)]">{l.notaCarga}</span>}
                      {l.tipo === "Producto digital" && l.estado === "Cargada" && l.cargoProductoDigitalId && digitalesPorId.get(l.cargoProductoDigitalId) && (
                        <>
                          <EntregaProductoDigital producto={digitalesPorId.get(l.cargoProductoDigitalId)!} esAdmin={esAdmin} onPdfCambiado={onProductoDigitalCambiado} />
                          {digitalesPorId.get(l.cargoProductoDigitalId)!.estado !== "Usado" && (
                            <EntregarLicencia ordenId={ordenId} lineaId={l.id} modo="reemplazar" onListo={async () => { await recargar(); await onCargado(); await onProductoDigitalCambiado?.(); }} />
                          )}
                        </>
                      )}
                      {/* Punto 5B: la licencia se elige al entregar, no al aprobar.
                          5B-2: o se compra (nace su solicitud "Por comprar" al aprobar). */}
                      {l.tipo === "Producto digital" && l.estado === "Aprobada" && !l.cargoProductoDigitalId && (
                        <>
                          {compras[l.id] && (
                            <span className="mt-0.5 flex flex-wrap items-center gap-1.5">
                              <span className={`inline-flex whitespace-nowrap rounded-full border px-2 py-0.5 text-[10.5px] font-semibold ${CHIP_COMPRA[compras[l.id].tono] ?? CHIP_COMPRA.neutro}`} title={`${compras[l.id].codigo} · Shipping V2 → Por comprar`}>
                                {compras[l.id].texto}
                              </span>
                              {puedeComprar && compras[l.id].clave === "falta_pedir" && l.solicitudId && (
                                <Link href={`/shipping-v2/items/nuevo?tipo=digital&solicitudes=${encodeURIComponent(l.solicitudId)}&volver=${encodeURIComponent(`/tecnicos/ordenes/${ordenId}`)}`}
                                  className="rounded-full bg-[var(--sg-lime)] px-2.5 py-0.5 text-[11px] font-bold text-[#151515] hover:opacity-90">
                                  Comprar
                                </Link>
                              )}
                            </span>
                          )}
                          <EntregarLicencia ordenId={ordenId} lineaId={l.id} modo="elegir" conSolicitud={!!l.solicitudId} onListo={async () => { await recargar(); await onCargado(); await onProductoDigitalCambiado?.(); }} />
                        </>
                      )}
                      {l.historial && (
                        <button type="button" onClick={() => setVerHistorial(verHistorial === l.id ? null : l.id)} className="mt-0.5 block text-[10px] text-[var(--sg-text-muted)] hover:text-[var(--sg-text-primary)]">
                          {verHistorial === l.id ? "Ocultar historial" : "Ver historial"}
                        </button>
                      )}
                      {verHistorial === l.id && (
                        <pre className="mt-1 whitespace-pre-wrap rounded border border-[var(--sg-border)] bg-[var(--sg-panel)] px-2 py-1 font-sans text-[10px] text-[var(--sg-text-secondary)]">{l.historial}</pre>
                      )}
                      {revirtiendo?.lineaId === l.id && (
                        <div className="mt-1.5 space-y-1.5 rounded-[var(--sg-radius-sm)] border border-[var(--sg-warning)]/50 bg-[var(--sg-warning-soft)] p-2">
                          <p className="text-[11px] text-[var(--sg-text-secondary)]">{REVERSA_TEXTO[revirtiendo.accion].ayuda}</p>
                          <input autoFocus value={revirtiendo.motivo} onChange={(e) => setRevirtiendo({ ...revirtiendo, motivo: e.target.value })} placeholder={REVERSA_TEXTO[revirtiendo.accion].placeholder} className={INPUT} />
                          <div className="flex justify-end gap-2">
                            <button type="button" onClick={() => setRevirtiendo(null)} className={BTN_SEC}>Volver</button>
                            <button type="button" disabled={ocupado === l.id} onClick={confirmarReversa} className={BTN_PRI}>{ocupado === l.id ? "Aplicando…" : `Confirmar: ${REVERSA_TEXTO[revirtiendo.accion].boton.toLowerCase()}`}</button>
                          </div>
                        </div>
                      )}
                      {vinculando === l.id && (
                        <div className="mt-1.5">
                          {vinculoElegido?.lineaId === l.id ? (
                            <div className="space-y-1.5">
                              <p className="text-xs text-[var(--sg-text-primary)]">Vincular: <b>{vinculoElegido.nombre}</b></p>
                              <AvisoNovedadVenta key={vinculoElegido.itemId} modulo="tecnicos" itemId={vinculoElegido.itemId} onEstado={setAvisoVinculo} />
                              <div className="flex gap-2">
                                <button type="button" onClick={() => { setVinculoElegido(null); setAvisoVinculo(null); }} className={BTN_SEC}>Cambiar</button>
                                <button type="button" disabled={ocupado === l.id || avisoVinculo?.pendiente !== false} onClick={() => void confirmarVinculo(l)} className={BTN_PRI}>{ocupado === l.id ? "Vinculando…" : "Vincular"}</button>
                              </div>
                            </div>
                          ) : (
                            <BuscadorRepuesto ordenId={ordenId} onElegir={(i) => { setAvisoVinculo(null); setVinculoElegido({ lineaId: l.id, itemId: i.id, nombre: i.nombre }); }} />
                          )}
                        </div>
                      )}
                    </td>
                    <td className="px-2 py-1.5 text-right align-top tabular-nums">{l.cantidad}</td>
                    <td className="px-2 py-1.5 text-right align-top tabular-nums">{mon(l.precioUnitario)}</td>
                    <td className="px-2 py-1.5 text-right align-top font-semibold tabular-nums text-[var(--sg-text-primary)]">{mon(subtotalLinea(l))}</td>
                    <td className="px-2 py-1.5 align-top">
                      {trabajos[l.id] ? (
                        <span className="flex flex-col items-start gap-0.5">
                          <EstadoTrabajo ordenId={ordenId} lineaId={l.id} visible={trabajos[l.id]} deshabilitado={ocupado === l.id} onCambiado={async () => { await recargar(); onActividad?.(); }} />
                          {trabajos[l.id].novedad && <span className="max-w-[180px] text-[10.5px] leading-snug text-[#FFB547]">{trabajos[l.id].novedad}</span>}
                          <span className="text-[10px] text-[var(--sg-text-muted)]">{estadoVisible(l).texto}</span>
                        </span>
                      ) : (() => { const e = estadoVisible(l); return <span className={`inline-flex whitespace-nowrap rounded-full border px-2 py-0.5 text-[10px] font-semibold ${TONO_BADGE[e.tono]}`}>{e.texto}</span>; })()}
                    </td>
                    <td className="whitespace-nowrap px-2 py-1.5 text-right align-top text-[11px]">
                      {puedePedidoAparte(l, compras[l.id]?.clave) && (
                        <button type="button" disabled={ocupado === l.id} onClick={() => setAparte(l.id)}
                          title="El repuesto sale a un pedido propio con su dinero; la orden se entrega sin esperarlo"
                          className="mr-2 text-[var(--sg-text-muted)] hover:text-[var(--sg-lime)]">Pedido aparte</button>
                      )}
                      {l.operacionId && pedidos[l.operacionId] && fasePedido(pedidos[l.operacionId]) === "vencido" && (l.estado === "Propuesta" || l.estado === "Aprobada") && (
                        <button type="button" disabled={ocupado === l.id} onClick={() => accionLinea(l, "PATCH", { accion: "reactivar" })} className="mr-2 text-[var(--sg-lime)] hover:underline">Reactivar cotización</button>
                      )}
                      {(l.estado === "Aprobada" || l.estado === "Cargada") && (() => {
                        const rv = reversas[l.id];
                        if (!rv) return null;
                        const permitidas = (["recotizar", "cancelar", "liberar"] as AccionReversa[]).filter((a) => rv[a].permitido);
                        if (permitidas.length === 0) {
                          // Nada se puede deshacer aquí: se dice por qué y dónde, en vez de esconderlo.
                          const motivo = rv.cancelar.motivo ?? rv.liberar.motivo;
                          return l.bajoPedido || l.operacionId
                            ? <span className="mr-2 cursor-help text-[var(--sg-text-muted)] underline decoration-dotted" title={motivo}>¿Deshacer?</span>
                            : null;
                        }
                        return permitidas.map((a) => (
                          <button key={a} type="button" disabled={ocupado === l.id} onClick={() => setRevirtiendo({ lineaId: l.id, accion: a, motivo: "" })}
                            className={`mr-2 ${a === "cancelar" ? "text-[var(--sg-text-muted)] hover:text-[var(--sg-danger)]" : "text-[var(--sg-text-muted)] hover:text-[var(--sg-lime)]"}`}>
                            {REVERSA_TEXTO[a].boton}
                          </button>
                        ));
                      })()}
                      {(l.estado === "Aprobada" || l.estado === "Cargada") && !l.operacionId && !l.bajoPedido && (["modificar", "quitar"] as AccionRetiro[]).map((a) => (
                        <button key={a} type="button" disabled={ocupado === l.id} onClick={() => setRevirtiendo({ lineaId: l.id, accion: a, motivo: "" })}
                          className={`mr-2 text-[var(--sg-text-muted)] ${a === "quitar" ? "hover:text-[var(--sg-danger)]" : "hover:text-[var(--sg-lime)]"}`}>
                          {REVERSA_TEXTO[a].boton}
                        </button>
                      ))}
                      {aceptaVincularArticulo(l) && !l.itemId && !l.operacionId && (
                        <button type="button" disabled={ocupado === l.id} onClick={() => setVinculando(vinculando === l.id ? null : l.id)} className="mr-2 text-[var(--sg-lime)] hover:underline">Vincular artículo</button>
                      )}
                      {esEditable(l) && (l.tipo === "Repuesto" || l.tipo === "Servicio") && !l.garantia && !l.grupoAlternativas && (
                        <button type="button" disabled={ocupado === l.id} onClick={() => setGarantiaEdit(garantiaEdit?.lineaId === l.id ? null : { lineaId: l.id, motivo: "", origen: "" })} className="mr-2 text-[var(--sg-text-muted)] hover:text-[var(--sg-info)]">Garantía</button>
                      )}
                      {esEditable(l) && l.garantia === "Propuesta" && esAdmin && (
                        <button type="button" disabled={ocupado === l.id} onClick={() => void accionLinea(l, "PATCH", { accion: "confirmar-garantia" }).then(() => onCargado())} className="mr-2 font-semibold text-[var(--sg-info)] hover:underline">Confirmar garantía</button>
                      )}
                      {esEditable(l) && (
                        <>
                          <button type="button" disabled={ocupado === l.id} onClick={() => setDetalle(detalle?.lineaId === l.id ? null : { lineaId: l.id, prioridad: normalizarPrioridad(l.prioridad), notaCliente: l.notaCliente ?? "", alternativaDe: "" })} className="mr-2 text-[var(--sg-text-muted)] hover:text-[var(--sg-lime)]">Ajustar</button>
                          <button type="button" disabled={ocupado === l.id} onClick={() => accionLinea(l, "PATCH", { accion: "rechazar" })} className="mr-2 text-[var(--sg-text-muted)] hover:text-[var(--sg-warning)]">Rechazar</button>
                          <button type="button" disabled={ocupado === l.id} onClick={() => accionLinea(l, "DELETE")} className="text-[var(--sg-text-muted)] hover:text-[var(--sg-danger)]" aria-label="Borrar línea">✕</button>
                        </>
                      )}
                      {l.estado === "Rechazada" && (
                        <button type="button" disabled={ocupado === l.id} onClick={() => accionLinea(l, "PATCH", { accion: "reabrir" })} className="text-[var(--sg-text-muted)] hover:text-[var(--sg-text-primary)]">Reabrir</button>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}

      {seleccionables.length > 0 && (
        <div className="flex flex-wrap items-center justify-between gap-2">
          <button type="button" onClick={() => setSeleccion(seleccion.size === seleccionables.length ? new Set() : new Set(seleccionables.map((l) => l.id)))} className="text-[11px] text-[var(--sg-text-muted)] hover:text-[var(--sg-text-primary)]">
            {seleccion.size === seleccionables.length ? "Quitar selección" : "Seleccionar todo lo pendiente"}
          </button>
          <div className="flex flex-wrap gap-2">
            {propuestasSel.length > 0 && (
              <button type="button" disabled={!!ocupado} onClick={rechazarSeleccion} className={BTN_SEC}>Cliente rechazó ({propuestasSel.length})</button>
            )}
            {aprobadasPendientes.length > 0 && seleccion.size === 0 && (
              <button type="button" disabled={!!ocupado} onClick={() => cargarAprobadas(aprobadasPendientes.map((l) => l.id))} className={BTN_SEC}>
                Reintentar carga ({aprobadasPendientes.length})
              </button>
            )}
            <button type="button" disabled={seleccion.size === 0 || !!ocupado} onClick={() => cargarAprobadas([...seleccion])} className={BTN_PRI}>
              {ocupado === "carga" ? "Cargando…" : `${propuestasSel.length > 0 ? "Aprobado en tienda" : "Reintentar carga"}${seleccion.size ? ` (${seleccion.size})` : ""}`}
            </button>
          </div>
        </div>
      )}

      {resultados && (
        <div className="rounded-[var(--sg-radius-md)] border border-[var(--sg-border)] bg-[var(--sg-panel)] p-3 text-xs">
          <p className="mb-1 font-bold text-[var(--sg-text-primary)]">
            {resultados.filter((r) => r.cargada).length} de {resultados.length} líneas con su artículo o servicio listo (todas suman a la Cuenta)
          </p>
          <ul className="space-y-0.5">
            {resultados.map((r) => (
              <li key={r.lineaId} className={r.cargada ? "text-[var(--sg-success)]" : "text-[var(--sg-warning)]"}>
                {r.cargada ? "✓" : "•"} {r.descripcion}
                {!r.cargada && ` — ${r.error ?? (r.esperandoPedido ? "aprobado, pasa a Compras para pedirlo" : r.accion.tipo === "pendiente" ? r.accion.motivo : "pendiente")}`}
              </li>
            ))}
          </ul>
          <button type="button" onClick={() => setResultados(null)} className="mt-2 text-[11px] text-[var(--sg-text-muted)] hover:text-[var(--sg-text-primary)]">Cerrar</button>
        </div>
      )}
    </section>
  );
}
