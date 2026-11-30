"use client";

// Anuncios → Shopify (30-nov-2026): cada producto de Shopify con su SKU del
// portal. "Seguros" se confirman en bloque; "Por revisar" uno por uno (se
// elige entre los candidatos o se escribe otro SKU). Vincular también deja en
// Shopify el SKU del portal. Cuando todo esté vinculado se enciende la
// sincronización (siguiente etapa).

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { Check, ExternalLink, Loader2, RefreshCw, Search, TriangleAlert, Unlink } from "lucide-react";
import type { Candidato, EstadoEmparejamiento } from "@/lib/shopify/emparejar";
import type { TonoIndicador } from "@/lib/shopify/reglas";
import type { FilaVinculoShopify, VistaVinculosShopify } from "@/lib/shopify/vinculos-servidor";

const ORDEN: EstadoEmparejamiento[] = ["seguro", "revisar", "sin_candidato", "vinculado"];
const ETIQUETA: Record<EstadoEmparejamiento, string> = { seguro: "Seguros", revisar: "Por revisar", sin_candidato: "Sin candidato", vinculado: "Vinculados" };
const TONO: Record<TonoIndicador, string> = {
  verde: "border-[#7BE495]/35 bg-[#7BE495]/10 text-[#9FEFB3]",
  naranja: "border-[#FF914D]/35 bg-[#FF914D]/10 text-[#FFB07A]",
  gris: "border-[#3A3A36] bg-[#151515] text-[#8F908A]",
  rojo: "border-[#FF6B6B]/35 bg-[#FF6B6B]/10 text-[#FF9C9C]",
};
const chip = "inline-flex shrink-0 items-center whitespace-nowrap rounded-full border px-1.5 py-px text-[10.5px] font-semibold";
const boton = "inline-flex h-7 items-center gap-1.5 rounded-lg border border-[#3A3B35] bg-[#1A1B17] px-2.5 text-[12px] font-semibold text-[#EDEDE7] transition hover:border-[#D7FF4F]/50 disabled:opacity-50";
const botonPrincipal = "inline-flex h-7 items-center gap-1.5 rounded-lg border border-[#D7FF4F] bg-[#D7FF4F] px-2.5 text-[12px] font-bold text-[#141510] disabled:opacity-50";
const input = "h-7 w-full min-w-0 rounded-lg border border-[#3A3B35] bg-[#151515] px-2 text-[12px] text-[#F5F5F5] outline-none focus:border-[#D7FF4F]/60";
const OTRO = "__otro__";

function dinero(v: number | null | undefined) {
  return typeof v === "number" ? `$${Number.isInteger(v) ? v : v.toFixed(2)}` : "";
}

function motivo(c: Candidato) {
  if (c.motivo === "sku") return "SKU igual";
  if (c.motivo === "sku_anterior") return "SKU anterior";
  if (c.motivo === "sku_proveedor") return "SKU proveedor";
  if (c.motivo === "titulo_igual") return "Título igual";
  return `Parecido ${Math.round(c.puntaje * 100)}%`;
}

function normal(t: string) {
  return t.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();
}

type Respuesta<T> = { success: boolean; data?: T; error?: string };

async function pedir<T>(url: string, init?: RequestInit): Promise<T> {
  const r = await fetch(url, { cache: "no-store", ...init, headers: { "Content-Type": "application/json", ...(init?.headers ?? {}) } });
  const j = (await r.json().catch(() => ({}))) as Respuesta<T>;
  if (!r.ok || !j.success) throw new Error(j.error || `Error ${r.status}`);
  return j.data as T;
}

/** Tras vincular un SKU, ninguna otra fila lo propone. */
function sinEseSku(filas: FilaVinculoShopify[], sku: string, varianteId: string): FilaVinculoShopify[] {
  return filas.map((f) => {
    if (f.varianteId === varianteId || f.resultado.estado === "vinculado" || !f.resultado.candidatos.some((c) => c.sku === sku)) return f;
    const candidatos = f.resultado.candidatos.filter((c) => c.sku !== sku);
    const estado: EstadoEmparejamiento = !candidatos.length ? "sin_candidato" : f.resultado.estado === "seguro" ? "revisar" : f.resultado.estado;
    return { ...f, resultado: { ...f.resultado, candidatos, estado } };
  });
}

export function VinculosShopifyClient({ buscarInicial }: { buscarInicial: string }) {
  const [vista, setVista] = useState<VistaVinculosShopify | null>(null);
  const [filas, setFilas] = useState<FilaVinculoShopify[]>([]);
  const [cargando, setCargando] = useState(true);
  const [error, setError] = useState("");
  const [filtro, setFiltro] = useState<EstadoEmparejamiento>("seguro");
  const [archivados, setArchivados] = useState(false);
  const [buscar, setBuscar] = useState(buscarInicial);
  const [eleccion, setEleccion] = useState<Record<string, string>>({});
  const [otro, setOtro] = useState<Record<string, string>>({});
  const [ocupadas, setOcupadas] = useState<Set<string>>(new Set());
  const [errores, setErrores] = useState<Record<string, string>>({});
  const [destello, setDestello] = useState<Set<string>>(new Set());
  const [lote, setLote] = useState<{ hechas: number; total: number; fallidas: number } | null>(null);
  const detener = useRef(false);

  const cargar = useCallback(async (fresco = false) => {
    setCargando(true);
    setError("");
    try {
      const datos = await pedir<VistaVinculosShopify>(`/api/shipping-v2/shopify/vinculos${fresco ? "?fresco=1" : ""}`);
      setVista(datos);
      setFilas(datos.filas);
      setErrores({});
      setFiltro((f) => (f === "seguro" && !datos.conteo.seguro ? "revisar" : f));
    } catch (e) {
      setError(e instanceof Error ? e.message : "No se pudo leer Shopify.");
    } finally {
      setCargando(false);
    }
  }, []);

  useEffect(() => { void cargar(); }, [cargar]);

  const visibles = useMemo(() => filas.filter((f) => archivados || f.estadoProducto !== "ARCHIVED"), [filas, archivados]);
  const conteo = useMemo(() => {
    const c: Record<EstadoEmparejamiento, number> = { seguro: 0, revisar: 0, sin_candidato: 0, vinculado: 0 };
    for (const f of visibles) c[f.resultado.estado]++;
    return c;
  }, [visibles]);
  const lista = useMemo(() => {
    const q = normal(buscar.trim());
    if (!q) return visibles.filter((f) => f.resultado.estado === filtro);
    return visibles.filter((f) =>
      normal([f.titulo, f.tituloVariante, f.skuShopify, f.resultado.vinculadoA ?? "", ...f.resultado.candidatos.flatMap((c) => [c.sku, c.nombre])].join(" ")).includes(q)
    );
  }, [visibles, filtro, buscar]);
  const nombreDeSku = useMemo(() => new Map((vista?.portal ?? []).map((p) => [p.sku, p])), [vista]);

  function skuElegido(f: FilaVinculoShopify) {
    const e = eleccion[f.varianteId] ?? f.resultado.candidatos[0]?.sku ?? OTRO;
    return e === OTRO ? String(otro[f.varianteId] ?? "").trim().toUpperCase() : e;
  }

  async function vincular(f: FilaVinculoShopify, sku: string): Promise<boolean> {
    if (!sku) {
      setErrores((x) => ({ ...x, [f.varianteId]: "Elige o escribe el SKU del portal." }));
      return false;
    }
    setOcupadas((s) => new Set(s).add(f.varianteId));
    setErrores(({ [f.varianteId]: _quitado, ...resto }) => resto);
    try {
      const r = await pedir<{ publicacion: { id: string }; skuShopify: string }>("/api/shipping-v2/shopify/vinculos", {
        method: "POST",
        body: JSON.stringify({ accion: "vincular", sku, productoId: f.productoId, varianteId: f.varianteId }),
      });
      setFilas((todas) =>
        sinEseSku(
          todas.map((x) => (x.varianteId === f.varianteId
            ? { ...x, skuShopify: r.skuShopify, publicacionId: r.publicacion.id, resultado: { ...x.resultado, estado: "vinculado", vinculadoA: sku, skuCorrecto: true, candidatos: [], aviso: undefined } }
            : x)),
          sku,
          f.varianteId
        )
      );
      setDestello((s) => new Set(s).add(f.varianteId));
      return true;
    } catch (e) {
      setErrores((x) => ({ ...x, [f.varianteId]: e instanceof Error ? e.message : "No se pudo vincular." }));
      return false;
    } finally {
      setOcupadas((s) => { const n = new Set(s); n.delete(f.varianteId); return n; });
    }
  }

  async function desvincular(f: FilaVinculoShopify) {
    if (!f.publicacionId) return;
    setOcupadas((s) => new Set(s).add(f.varianteId));
    try {
      await pedir("/api/shipping-v2/shopify/vinculos", { method: "POST", body: JSON.stringify({ accion: "desvincular", publicacionId: f.publicacionId }) });
      await cargar();
    } catch (e) {
      setErrores((x) => ({ ...x, [f.varianteId]: e instanceof Error ? e.message : "No se pudo desvincular." }));
    } finally {
      setOcupadas((s) => { const n = new Set(s); n.delete(f.varianteId); return n; });
    }
  }

  async function vincularSeguros() {
    const pendientes = lista.filter((f) => f.resultado.estado === "seguro" && f.resultado.candidatos[0]);
    detener.current = false;
    let hechas = 0;
    let fallidas = 0;
    setLote({ hechas, total: pendientes.length, fallidas });
    const usados = new Set<string>();
    for (const f of pendientes) {
      if (detener.current) break;
      const sku = f.resultado.candidatos[0].sku;
      if (usados.has(sku)) {
        hechas++;
        setLote({ hechas, total: pendientes.length, fallidas });
        continue;
      }
      usados.add(sku);
      const ok = await vincular(f, sku);
      hechas++;
      if (!ok) fallidas++;
      setLote({ hechas, total: pendientes.length, fallidas });
    }
    setLote((l) => (l && !l.fallidas ? null : l));
  }

  if (cargando && !vista) {
    return (
      <div className="flex items-center gap-2 rounded-lg border border-[#2E2F28] bg-[#171814] px-3 py-3 text-[12.5px] text-[#8F908A]">
        <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> Leyendo Shopify y el portal…
      </div>
    );
  }
  if (error && !vista) {
    return (
      <div className="flex items-center gap-3 rounded-lg border border-orange-300/25 bg-orange-300/10 px-3 py-2 text-[12.5px] text-orange-100">
        {error}
        <button type="button" className={boton} onClick={() => cargar()}>Reintentar</button>
      </div>
    );
  }

  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center gap-2">
        <div role="tablist" className="inline-flex overflow-hidden rounded-lg border border-[#3A3B35]">
          {ORDEN.map((e, i) => (
            <button
              key={e}
              type="button"
              role="tab"
              aria-selected={!buscar && filtro === e}
              onClick={() => { setFiltro(e); setBuscar(""); }}
              className={`h-8 px-3 text-[12.5px] font-semibold ${i ? "border-l border-[#3A3B35]" : ""} ${!buscar && filtro === e ? "bg-[#D7FF4F] font-bold text-[#141510]" : "bg-[#151515] text-[#B4B5AC]"}`}
            >
              {ETIQUETA[e]} · {conteo[e]}
            </button>
          ))}
        </div>
        <label className="relative w-64 max-w-full">
          <Search className="pointer-events-none absolute left-2 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[#6F706B]" aria-hidden="true" />
          <input value={buscar} onChange={(e) => setBuscar(e.target.value)} placeholder="Título o SKU" className={`${input} h-8 pl-7`} />
        </label>
        <label className="flex items-center gap-1.5 text-[12px] text-[#B4B5AC]">
          <input type="checkbox" checked={archivados} onChange={(e) => setArchivados(e.target.checked)} className="accent-[#D7FF4F]" />
          Archivados
        </label>
        <span className="ml-auto flex items-center gap-2">
          {!buscar && filtro === "seguro" && conteo.seguro ? (
            lote && lote.hechas < lote.total ? (
              <button type="button" className={boton} onClick={() => { detener.current = true; }}>
                <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" /> {lote.hechas}/{lote.total} · Detener
              </button>
            ) : (
              <button type="button" className={botonPrincipal} onClick={vincularSeguros} disabled={ocupadas.size > 0} title="Vincula todos los seguros de esta lista y deja en Shopify el SKU del portal">
                <Check className="h-3.5 w-3.5" aria-hidden="true" /> Vincular {lista.length}
              </button>
            )
          ) : null}
          <button type="button" className={boton} onClick={() => cargar(true)} disabled={cargando || Boolean(lote && lote.hechas < lote.total)} title="Volver a leer Shopify">
            <RefreshCw className={`h-3.5 w-3.5 ${cargando ? "animate-spin" : ""}`} aria-hidden="true" />
          </button>
        </span>
      </div>

      {lote && lote.hechas >= lote.total && lote.fallidas ? (
        <p className="rounded-lg border border-[#FF914D]/35 bg-[#FF914D]/10 px-3 py-1.5 text-[12px] text-[#FFB07A]">
          {lote.total - lote.fallidas} vinculados · {lote.fallidas} con error (quedan en la lista con el motivo).
        </p>
      ) : null}

      <div className="overflow-hidden rounded-lg border border-[#2E2F28] bg-[#171814]">
        {!lista.length ? (
          <p className="px-3 py-3 text-[12.5px] text-[#8F908A]">{buscar ? "Nada coincide." : filtro === "vinculado" ? "Aún no hay vínculos." : "Nada en esta lista."}</p>
        ) : (
          <ol className="divide-y divide-[#24251F]">
            {lista.slice(0, 300).map((f) => {
              const r = f.resultado;
              const ocupada = ocupadas.has(f.varianteId);
              const elegido = eleccion[f.varianteId] ?? r.candidatos[0]?.sku ?? OTRO;
              const candidato = r.candidatos.find((c) => c.sku === elegido);
              const vinculado = r.estado === "vinculado";
              const portal = vinculado ? nombreDeSku.get(r.vinculadoA ?? "") : undefined;
              return (
                <li key={f.varianteId} className={`grid gap-2 px-3 py-2 md:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_auto] md:items-center ${destello.has(f.varianteId) ? "animate-[sg-destello_600ms_ease-out]" : ""}`}>
                  {/* Shopify */}
                  <div className="min-w-0">
                    <a href={f.urlAdmin} target="_blank" rel="noreferrer" className="flex min-w-0 items-center gap-1 text-[12.5px] font-semibold text-[#E6E6E1] hover:text-[#D7FF4F]" title="Abrir en Shopify">
                      <span className="truncate">{f.titulo}{f.tituloVariante ? ` · ${f.tituloVariante}` : ""}</span>
                      <ExternalLink className="h-3 w-3 shrink-0 opacity-60" aria-hidden="true" />
                    </a>
                    <div className="mt-0.5 flex min-w-0 flex-wrap items-center gap-1.5 text-[11px] text-[#8F908A]">
                      <span className="font-mono text-[#B4B5AC]">{f.skuShopify || "sin SKU"}</span>
                      <span className={`${chip} ${TONO[f.indicador.tono]}`} title={f.indicador.detalle}>{f.indicador.etiqueta}</span>
                      {dinero(f.precio)}
                      {f.stock !== null ? <span>· stock {f.stock}</span> : null}
                      {f.vendeSinStock ? <span className={`${chip} ${TONO.naranja}`} title="En Shopify está encendido «Continuar vendiendo cuando esté agotado»: se puede comprar con stock 0">Vende sin stock</span> : null}
                    </div>
                  </div>

                  {/* Portal */}
                  <div className="min-w-0">
                    {vinculado ? (
                      <div className="min-w-0 text-[12px]">
                        <div className="flex min-w-0 items-center gap-1.5">
                          <span className="font-mono font-semibold text-[#D7FF4F]">{r.vinculadoA}</span>
                          <span className="truncate text-[#B4B5AC]">{portal?.nombre ?? ""}</span>
                        </div>
                        <div className="mt-0.5 text-[11px] text-[#8F908A]">
                          {r.skuCorrecto ? "SKU igual en Shopify" : <span className="text-[#FFB07A]">SKU pendiente en Shopify</span>}
                          {portal ? ` · ${dinero(portal.precio)} · stock ${portal.stock}` : ""}
                        </div>
                      </div>
                    ) : (
                      <div className="space-y-1">
                        <select
                          value={elegido}
                          onChange={(e) => setEleccion((x) => ({ ...x, [f.varianteId]: e.target.value }))}
                          className={input}
                          disabled={ocupada}
                        >
                          {r.candidatos.map((c) => (
                            <option key={c.sku} value={c.sku}>{`${c.sku} · ${c.nombre.slice(0, 60)} · ${dinero(c.precio) || "s/p"} · stock ${c.stock}`}</option>
                          ))}
                          <option value={OTRO}>Otro SKU…</option>
                        </select>
                        {elegido === OTRO ? (
                          <input
                            list="skus-portal"
                            value={otro[f.varianteId] ?? ""}
                            onChange={(e) => setOtro((x) => ({ ...x, [f.varianteId]: e.target.value }))}
                            placeholder="LAP-000123"
                            className={`${input} font-mono`}
                            disabled={ocupada}
                          />
                        ) : candidato ? (
                          <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
                            <span className={`${chip} ${candidato.motivo === "titulo_parecido" ? TONO.gris : TONO.verde}`}>{motivo(candidato)}</span>
                            {r.aviso ? <span className="flex items-center gap-1 text-[#FFB07A]"><TriangleAlert className="h-3 w-3" aria-hidden="true" />{r.aviso}</span> : null}
                          </div>
                        ) : null}
                      </div>
                    )}
                    {errores[f.varianteId] ? <p className="mt-1 text-[11px] text-[#FF9C9C] animate-[sg-sacudir_300ms_ease-out]">{errores[f.varianteId]}</p> : null}
                  </div>

                  {/* Acciones */}
                  <div className="flex items-center justify-end gap-1.5">
                    {vinculado ? (
                      <>
                        {!r.skuCorrecto ? (
                          <button type="button" className={boton} disabled={ocupada} onClick={() => vincular(f, r.vinculadoA ?? "")} title={`Dejar ${r.vinculadoA} como SKU en Shopify`}>
                            {ocupada ? <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" /> : null} Corregir SKU
                          </button>
                        ) : null}
                        <button type="button" className={boton} disabled={ocupada || !f.publicacionId} onClick={() => desvincular(f)} title="Quitar el vínculo (no cambia nada en Shopify)">
                          <Unlink className="h-3.5 w-3.5" aria-hidden="true" />
                        </button>
                      </>
                    ) : (
                      <button
                        type="button"
                        className={r.estado === "seguro" ? botonPrincipal : boton}
                        disabled={ocupada || Boolean(lote && lote.hechas < lote.total)}
                        onClick={() => vincular(f, skuElegido(f))}
                        title={skuElegido(f) && skuElegido(f) !== f.skuShopify.toUpperCase() ? `Vincula y deja ${skuElegido(f)} como SKU en Shopify` : "Vincular"}
                      >
                        {ocupada ? <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" /> : <Check className="h-3.5 w-3.5" aria-hidden="true" />} Vincular
                      </button>
                    )}
                  </div>
                </li>
              );
            })}
          </ol>
        )}
        {lista.length > 300 ? <p className="border-t border-[#24251F] px-3 py-1.5 text-[11.5px] text-[#8F908A]">Mostrando 300 de {lista.length}. Usa el buscador para encontrar el resto.</p> : null}
      </div>

      <datalist id="skus-portal">
        {(vista?.portal ?? []).map((p) => (
          <option key={p.sku} value={p.sku}>{`${p.nombre.slice(0, 70)} · ${dinero(p.precio)} · stock ${p.stock}`}</option>
        ))}
      </datalist>
      <p className="text-[11px] text-[#6F706B]">
        Leído {vista ? new Date(vista.leidoEn).toLocaleTimeString("es-EC", { hour: "2-digit", minute: "2-digit" }) : ""} ·{" "}
        <Link href="/shipping-v2/anuncios" className="hover:text-[#D7FF4F]">Volver a Anuncios</Link>
      </p>
    </div>
  );
}
