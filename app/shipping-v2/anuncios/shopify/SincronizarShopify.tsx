"use client";

// Anuncios → Shopify → Sincronizar (etapa 2, 30-nov-2026): lo que el portal
// le mandaría a Shopify (precio y stock en la tienda Otavalo) y por qué. El
// portal manda; Shopify refleja. Cualquiera que publica puede sincronizar UN
// artículo; aplicar todo y encender la automática es del Administrador.

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Check, ChevronLeft, ChevronRight, Loader2, Power, RefreshCw, TriangleAlert } from "lucide-react";
import type { AjustesShopifyAdmin, PlanParaPantalla, ResultadoSincronizacion } from "@/lib/shopify/sincronizacion-servidor";

type Filtro = "cambios" | "iguales" | "omitidos";
const ETIQUETA: Record<Filtro, string> = { cambios: "Con diferencias", iguales: "Al día", omitidos: "No se sincronizan" };
const AYUDA: Record<Filtro, string> = {
  cambios: "El precio o el stock de Shopify no coinciden con el portal. Al sincronizar, Shopify queda como el portal.",
  iguales: "Shopify ya muestra el mismo precio y stock que el portal.",
  omitidos: "Vinculados que todavía no se sincronizan (por ejemplo, con varios colores sin repartir, licencias o archivados).",
};
const POR_PAGINA = 50;
const boton = "inline-flex h-7 items-center gap-1.5 rounded-lg border border-[#3A3B35] bg-[#1A1B17] px-2.5 text-[12px] font-semibold text-[#EDEDE7] transition hover:border-[#D7FF4F]/50 disabled:opacity-50";
const botonPrincipal = "inline-flex h-7 items-center gap-1.5 rounded-lg border border-[#D7FF4F] bg-[#D7FF4F] px-2.5 text-[12px] font-bold text-[#141510] disabled:opacity-50";
const chip = "inline-flex shrink-0 items-center whitespace-nowrap rounded-full border px-1.5 py-px text-[10.5px] font-semibold";

function dinero(v: number | null | undefined) {
  return typeof v === "number" ? `$${Number.isInteger(v) ? v : v.toFixed(2)}` : "—";
}

function filtroDe(p: PlanParaPantalla): Filtro {
  if (p.omitido) return "omitidos";
  return p.cambios.length ? "cambios" : "iguales";
}

type Datos = { planes: PlanParaPantalla[]; ajustes: AjustesShopifyAdmin; esAdministrador: boolean };

async function pedir<T>(url: string, init?: RequestInit): Promise<T> {
  const r = await fetch(url, { cache: "no-store", ...init, headers: { "Content-Type": "application/json", ...(init?.headers ?? {}) } });
  const j = (await r.json().catch(() => ({}))) as { success: boolean; data?: T; error?: string };
  if (!r.ok || !j.success) throw new Error(j.error || `Error ${r.status}`);
  return j.data as T;
}

export function SincronizarShopify() {
  const [datos, setDatos] = useState<Datos | null>(null);
  const [cargando, setCargando] = useState(true);
  const [error, setError] = useState("");
  const [filtro, setFiltro] = useState<Filtro>("cambios");
  const [pagina, setPagina] = useState(0);
  const [ocupados, setOcupados] = useState<Set<string>>(new Set());
  const [resultado, setResultado] = useState<Record<string, ResultadoSincronizacion>>({});
  const [lote, setLote] = useState<{ hechas: number; total: number } | null>(null);
  const [aviso, setAviso] = useState("");
  const [cambiandoAuto, setCambiandoAuto] = useState(false);
  const detener = useRef(false);

  const cargar = useCallback(async (fresco = false) => {
    setCargando(true);
    setError("");
    try {
      setDatos(await pedir<Datos>(`/api/shipping-v2/shopify/sincronizar${fresco ? "?fresco=1" : ""}`));
    } catch (e) {
      setError(e instanceof Error ? e.message : "No se pudo leer Shopify.");
    } finally {
      setCargando(false);
    }
  }, []);
  useEffect(() => { void cargar(); }, [cargar]);
  useEffect(() => { setPagina(0); }, [filtro]);

  const conteo = useMemo(() => {
    const c: Record<Filtro, number> = { cambios: 0, iguales: 0, omitidos: 0 };
    for (const p of datos?.planes ?? []) c[filtroDe(p)]++;
    return c;
  }, [datos]);
  const lista = useMemo(() => (datos?.planes ?? []).filter((p) => filtroDe(p) === filtro).sort((a, b) => a.sku.localeCompare(b.sku)), [datos, filtro]);
  const paginas = Math.max(1, Math.ceil(lista.length / POR_PAGINA));
  const actual = Math.min(pagina, paginas - 1);
  const enPagina = lista.slice(actual * POR_PAGINA, (actual + 1) * POR_PAGINA);

  function marcarHecho(resultados: ResultadoSincronizacion[]) {
    setResultado((x) => ({ ...x, ...Object.fromEntries(resultados.map((r) => [r.sku, r])) }));
    setDatos((d) => d && {
      ...d,
      planes: d.planes.map((p) => {
        const r = resultados.find((x) => x.sku === p.sku);
        if (!r?.ok || r.omitido || r.avisos.some((a) => a.includes("cambió en Shopify"))) return p;
        return { ...p, cambios: [], precio: undefined, stock: undefined, bloquearSinStock: undefined, shopify: { stock: p.portal.stock, precio: p.portal.precio ?? p.shopify.precio } };
      }),
    });
  }

  async function sincronizar(skus: string[]) {
    setOcupados((s) => new Set([...s, ...skus]));
    try {
      const { resultados } = await pedir<{ resultados: ResultadoSincronizacion[] }>("/api/shipping-v2/shopify/sincronizar", { method: "POST", body: JSON.stringify({ accion: "aplicar", skus }) });
      marcarHecho(resultados);
      return resultados;
    } catch (e) {
      const mensaje = e instanceof Error ? e.message : "No se pudo sincronizar.";
      setResultado((x) => ({ ...x, ...Object.fromEntries(skus.map((sku) => [sku, { sku, ok: false, cambios: [], error: mensaje, avisos: [] }])) }));
      return [];
    } finally {
      setOcupados((s) => { const n = new Set(s); skus.forEach((k) => n.delete(k)); return n; });
    }
  }

  async function aplicarTodo() {
    const skus = lista.map((p) => p.sku);
    detener.current = false;
    setAviso("");
    let errores = 0;
    setLote({ hechas: 0, total: skus.length });
    for (let i = 0; i < skus.length; i += 10) {
      if (detener.current) break;
      const r = await sincronizar(skus.slice(i, i + 10));
      errores += r.length ? r.filter((x) => !x.ok).length : Math.min(10, skus.length - i);
      setLote({ hechas: Math.min(skus.length, i + 10), total: skus.length });
    }
    setLote(null);
    setAviso(errores ? `Listo, con ${errores} error(es): quedan en la lista con el motivo.` : "Listo: Shopify quedó como el portal.");
  }

  async function cambiarAutomatica() {
    if (!datos) return;
    setCambiandoAuto(true);
    try {
      const { ajustes } = await pedir<{ ajustes: AjustesShopifyAdmin }>("/api/shipping-v2/shopify/sincronizar", { method: "POST", body: JSON.stringify({ accion: "automatica", encendida: !datos.ajustes.sincronizacionAutomatica }) });
      setDatos({ ...datos, ajustes });
    } catch (e) {
      setAviso(e instanceof Error ? e.message : "No se pudo cambiar.");
    } finally {
      setCambiandoAuto(false);
    }
  }

  if (cargando && !datos) {
    return <div className="flex items-center gap-2 rounded-lg border border-[#2E2F28] bg-[#171814] px-3 py-3 text-[12.5px] text-[#8F908A]"><Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> Comparando el portal con Shopify…</div>;
  }
  if (error && !datos) {
    return <div className="flex items-center gap-3 rounded-lg border border-orange-300/25 bg-orange-300/10 px-3 py-2 text-[12.5px] text-orange-100">{error}<button type="button" className={boton} onClick={() => cargar()}>Reintentar</button></div>;
  }
  if (!datos) return null;
  const auto = datos.ajustes.sincronizacionAutomatica;
  const enLote = Boolean(lote);

  const paginacion = lista.length > POR_PAGINA ? (
    <span className="flex items-center gap-1 text-[12px] text-[#8F908A]">
      <button type="button" className={`${boton} px-1.5`} disabled={actual === 0} onClick={() => setPagina(actual - 1)} aria-label="Página anterior"><ChevronLeft className="h-3.5 w-3.5" aria-hidden="true" /></button>
      {actual * POR_PAGINA + 1}–{Math.min(lista.length, (actual + 1) * POR_PAGINA)} de {lista.length}
      <button type="button" className={`${boton} px-1.5`} disabled={actual >= paginas - 1} onClick={() => setPagina(actual + 1)} aria-label="Página siguiente"><ChevronRight className="h-3.5 w-3.5" aria-hidden="true" /></button>
    </span>
  ) : null;

  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center gap-2">
        <div role="tablist" className="inline-flex overflow-hidden rounded-lg border border-[#3A3B35]">
          {(["cambios", "iguales", "omitidos"] as const).map((f, i) => (
            <button key={f} type="button" role="tab" aria-selected={filtro === f} title={AYUDA[f]} onClick={() => setFiltro(f)}
              className={`h-8 px-3 text-[12.5px] font-semibold ${i ? "border-l border-[#3A3B35]" : ""} ${filtro === f ? "bg-[#D7FF4F] font-bold text-[#141510]" : "bg-[#151515] text-[#B4B5AC]"}`}>
              {ETIQUETA[f]} · {conteo[f]}
            </button>
          ))}
        </div>
        <button
          type="button"
          className={`${boton} ${auto ? "border-[#7BE495]/50 text-[#9FEFB3]" : ""}`}
          disabled={!datos.esAdministrador || cambiandoAuto}
          onClick={cambiarAutomatica}
          title={datos.esAdministrador ? "Una vez al día, Shopify se pone igual que el portal sin que nadie lo pida" : "Solo un Administrador la enciende o apaga"}
        >
          {cambiandoAuto ? <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" /> : <Power className="h-3.5 w-3.5" aria-hidden="true" />}
          Automática: {auto ? "encendida" : "apagada"}
        </button>
        {datos.ajustes.ultima ? (
          <span className="text-[11.5px] text-[#8F908A]" title={`Origen: ${datos.ajustes.ultima.origen}`}>
            Última: {new Date(datos.ajustes.ultima.en).toLocaleString("es-EC", { day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit", timeZone: "America/Guayaquil" })} · {datos.ajustes.ultima.cambios} cambios{datos.ajustes.ultima.errores ? ` · ${datos.ajustes.ultima.errores} errores` : ""}
          </span>
        ) : null}
        <span className="ml-auto flex items-center gap-2">
          {paginacion}
          {filtro === "cambios" && conteo.cambios && datos.esAdministrador ? (
            enLote ? (
              <button type="button" className={boton} onClick={() => { detener.current = true; }}>
                <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" /> {lote?.hechas}/{lote?.total} · Detener
              </button>
            ) : (
              <button type="button" className={botonPrincipal} onClick={aplicarTodo} disabled={ocupados.size > 0} title="Deja Shopify igual que el portal en todos los de esta lista">
                <Check className="h-3.5 w-3.5" aria-hidden="true" /> Sincronizar los {conteo.cambios}
              </button>
            )
          ) : null}
          <button type="button" className={boton} onClick={() => cargar(true)} disabled={cargando || enLote} title="Volver a comparar">
            <RefreshCw className={`h-3.5 w-3.5 ${cargando ? "animate-spin" : ""}`} aria-hidden="true" />
          </button>
        </span>
      </div>
      <p className="text-[11.5px] text-[#8F908A]">{AYUDA[filtro]}</p>
      {aviso ? <p className="rounded-lg border border-[#7BE495]/30 bg-[#7BE495]/10 px-3 py-1.5 text-[12px] text-[#9FEFB3] animate-[sg-entrada_160ms_ease-out]">{aviso}</p> : null}

      <div className="overflow-hidden rounded-lg border border-[#2E2F28] bg-[#171814]">
        {!enPagina.length ? (
          <p className="px-3 py-3 text-[12.5px] text-[#8F908A]">{filtro === "cambios" ? "Todo al día. ✓" : "Nada aquí."}</p>
        ) : (
          <table className="w-full text-[12px]">
            <thead className="bg-[#1A1B17] text-[10.5px] uppercase tracking-wide text-[#8F908A]">
              <tr>
                <th className="px-3 py-1.5 text-left font-bold">Artículo</th>
                <th className="px-2 py-1.5 text-right font-bold" title="Portal → Shopify">Precio</th>
                <th className="px-2 py-1.5 text-right font-bold" title="Portal → Shopify (sucursal Otavalo)">Stock</th>
                <th className="px-3 py-1.5 text-left font-bold">Qué cambia</th>
                <th className="px-3 py-1.5" />
              </tr>
            </thead>
            <tbody className="divide-y divide-[#24251F]">
              {enPagina.map((p) => {
                const r = resultado[p.sku];
                const ocupado = ocupados.has(p.sku);
                const precioDistinto = Boolean(p.precio);
                const stockDistinto = Boolean(p.stock);
                return (
                  <tr key={p.sku} className="align-top animate-[sg-entrada_160ms_ease-out]">
                    <td className="max-w-0 px-3 py-1.5">
                      <div className="font-mono font-semibold text-[#E6E6E1]">{p.sku}</div>
                      <div className="truncate text-[11px] text-[#8F908A]" title={p.nombre}>{p.nombre}</div>
                    </td>
                    <td className="whitespace-nowrap px-2 py-1.5 text-right">
                      <span className="text-[#E6E6E1]">{dinero(p.portal.precio)}</span>
                      <span className={precioDistinto ? "text-[#FFB07A]" : "text-[#6F706B]"}> / {dinero(p.shopify.precio)}</span>
                    </td>
                    <td className="whitespace-nowrap px-2 py-1.5 text-right">
                      <span className="text-[#E6E6E1]">{p.portal.stock}</span>
                      <span className={stockDistinto ? "text-[#FFB07A]" : "text-[#6F706B]"}> / {p.shopify.stock ?? "—"}</span>
                    </td>
                    <td className="px-3 py-1.5">
                      <div className="flex flex-wrap gap-1">
                        {p.omitido ? <span className="text-[11px] text-[#8F908A]">{p.omitido}</span> : null}
                        {p.cambios.map((c) => <span key={c} className={`${chip} border-[#FF914D]/35 bg-[#FF914D]/10 text-[#FFB07A]`}>{c}</span>)}
                      </div>
                      {p.avisos.length ? <div className="mt-0.5 flex items-center gap-1 text-[11px] text-[#8F908A]"><TriangleAlert className="h-3 w-3 shrink-0" aria-hidden="true" />{p.avisos.join(" · ")}</div> : null}
                      {r?.error ? <div className="mt-0.5 text-[11px] text-[#FF9C9C] animate-[sg-sacudir_300ms_ease-out]">{r.error}</div> : null}
                      {r?.ok && r.cambios.length ? <div className="mt-0.5 text-[11px] text-[#9FEFB3]">Sincronizado: {r.cambios.join(" · ")}</div> : null}
                    </td>
                    <td className="whitespace-nowrap px-3 py-1.5 text-right">
                      {!p.omitido && p.cambios.length ? (
                        <button type="button" className={boton} disabled={ocupado || enLote} onClick={() => sincronizar([p.sku])} title="Deja este artículo en Shopify igual que en el portal">
                          {ocupado ? <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" /> : <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />} Sincronizar
                        </button>
                      ) : null}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
      </div>
      <div className="flex justify-end">{paginacion}</div>
    </div>
  );
}
