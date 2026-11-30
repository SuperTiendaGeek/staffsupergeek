"use client";

// Punto 18 (25-oct-2026): "Publicaciones" en la ficha (Administrador y Staff).
// Una fila por anuncio: canal · quién y cuándo · estado. Los retirados quedan
// como historial. Lo marcado antes del gestor (casillas de Recepción) se
// muestra con su "quién y cuándo" si existe; nunca se inventa un dato.
//
// Shopify (30-nov-2026): si el SKU está vinculado, el chip muestra el estado
// EN VIVO del producto en Shopify (En la web · Oculto en la web · Borrador ·
// Archivado…) con su stock y precio, y un lápiz abre la edición en el admin de
// Shopify. Sin vínculo: "Sin vincular" lleva a la pantalla de vínculos.

import { useEffect, useState } from "react";
import Link from "next/link";
import { ChevronDown, ExternalLink, Loader2, Megaphone, RefreshCw, SquarePen } from "lucide-react";
import type { FichaPublicacion } from "@/lib/shipping-v2/ficha-articulo";
import type { IndicadorShopify, TonoIndicador } from "@/lib/shopify/reglas";

const VISIBLES = 4;

const TONO_SHOPIFY: Record<TonoIndicador, string> = {
  verde: "border-[#7BE495]/35 bg-[#7BE495]/10 text-[#9FEFB3]",
  naranja: "border-[#FF914D]/35 bg-[#FF914D]/10 text-[#FFB07A]",
  gris: "border-[#3A3A36] bg-[#151515] text-[#8F908A]",
  rojo: "border-[#FF6B6B]/35 bg-[#FF6B6B]/10 text-[#FF9C9C]",
};

type EnVivo = { indicador: IndicadorShopify; skus: string[]; precio: number | null; stock: number | null; variantes: number; vendeSinStock?: boolean; urlAdmin: string };

/** Estado del producto en Shopify, leído al abrir la ficha. */
function useEstadoShopify(productoId?: string, varianteIds = "", version = 0) {
  const [estado, setEstado] = useState<{ cargando: boolean; datos: EnVivo | null }>({ cargando: Boolean(productoId), datos: null });
  useEffect(() => {
    if (!productoId) return;
    const control = new AbortController();
    setEstado({ cargando: true, datos: null });
    const q = new URLSearchParams({ productoId, ...(varianteIds ? { varianteIds } : {}) });
    fetch(`/api/shipping-v2/shopify/estado?${q}`, { signal: control.signal, cache: "no-store" })
      .then((r) => r.json())
      .then((j) => setEstado({ cargando: false, datos: j?.success ? (j.data as EnVivo) : null }))
      .catch(() => { if (!control.signal.aborted) setEstado({ cargando: false, datos: null }); });
    return () => control.abort();
  }, [productoId, varianteIds, version]);
  return estado;
}

function ChipShopify({ p, sku, cargando, datos }: { p: FichaPublicacion; sku?: string; cargando: boolean; datos: EnVivo | null }) {
  if (!p.shopify?.productoId) {
    return (
      <Link
        href={`/shipping-v2/anuncios/shopify${sku ? `?buscar=${encodeURIComponent(sku)}` : ""}`}
        className={`inline-flex shrink-0 items-center whitespace-nowrap rounded-full border px-2 py-px text-[10.5px] font-semibold transition hover:border-[#D7FF4F]/50 ${TONO_SHOPIFY.gris}`}
        title="Este SKU aún no está vinculado a su producto de Shopify"
      >
        Sin vincular
      </Link>
    );
  }
  if (cargando) return <span className={`inline-flex shrink-0 items-center rounded-full border px-2 py-px text-[10.5px] font-semibold opacity-60 ${TONO_SHOPIFY.gris}`}>Shopify…</span>;
  const indicador: IndicadorShopify = datos?.indicador ?? { clave: "sin_conexion", etiqueta: "Sin conexión", tono: "gris", detalle: "No se pudo leer Shopify ahora." };
  return (
    <span
      className={`inline-flex shrink-0 items-center whitespace-nowrap rounded-full border px-2 py-px text-[10.5px] font-semibold animate-[sg-entrada_160ms_ease-out] ${TONO_SHOPIFY[indicador.tono]}`}
      title={`${indicador.detalle} · En el portal: ${p.estado}`}
    >
      {indicador.etiqueta}
    </span>
  );
}

function DetalleShopify({ datos, sku }: { datos: EnVivo | null; sku?: string }) {
  if (!datos) return null;
  const otros = sku ? datos.skus.filter((x) => x.trim().toUpperCase() !== sku.trim().toUpperCase()) : [];
  return (
    <span className="shrink-0 whitespace-nowrap text-[11px] text-[#8F908A]">
      {datos.stock !== null ? `Stock ${datos.stock}${datos.variantes > 1 ? ` en ${datos.variantes} variantes` : ""}` : ""}
      {datos.precio !== null ? ` · $${Number.isInteger(datos.precio) ? datos.precio : datos.precio.toFixed(2)}` : ""}
      {otros.length ? <span className="text-[#FFB07A]" title={`En Shopify: ${otros.join(", ")}`}> · SKU distinto</span> : null}
      {datos.vendeSinStock ? <span className="text-[#FFB07A]" title="En Shopify está encendido «Continuar vendiendo cuando esté agotado»"> · Vende sin stock</span> : null}
    </span>
  );
}

const TONO_ESTADO: Record<FichaPublicacion["estado"], string> = {
  Publicado: "border-[#7BE495]/35 bg-[#7BE495]/10 text-[#9FEFB3]",
  "Por retirar": "border-[#FF914D]/35 bg-[#FF914D]/10 text-[#FFB07A]",
  Borrador: "border-[#3A3A36] bg-[#151515] text-[#8F908A]",
  Retirado: "border-[#3A3A36] bg-[#151515] text-[#6F706B]",
};

const COLOR_CANAL: Record<string, string> = {
  Marketplace: "bg-[#4FC3FF]",
  "Grupos Facebook": "bg-[#8B73FF]",
  "Mercado Libre": "bg-[#F4E85B]",
  Shopify: "bg-[#7BE495]",
};

function fechaHora(valor?: string) {
  if (!valor) return "";
  const fecha = new Date(valor);
  if (Number.isNaN(fecha.getTime())) return valor;
  return new Intl.DateTimeFormat("es-EC", {
    day: "2-digit",
    month: "short",
    year: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
    timeZone: "America/Guayaquil",
  }).format(fecha).replace(",", "");
}

function quienCuando(quien?: string, cuando?: string) {
  return [quien, fechaHora(cuando)].filter(Boolean).join(" · ");
}

function Fila({ p, sku }: { p: FichaPublicacion; sku?: string }) {
  const vinculado = Boolean(p.shopify?.productoId);
  const [version, setVersion] = useState(0);
  const [sincronizando, setSincronizando] = useState(false);
  const [mensaje, setMensaje] = useState<{ texto: string; error?: boolean } | null>(null);
  const { cargando, datos } = useEstadoShopify(vinculado ? p.shopify?.productoId : undefined, (p.shopify?.varianteIds ?? []).join(","), version);

  // Etapa 2: deja precio y stock de Shopify igual que el portal (solo este SKU).
  async function sincronizar() {
    if (!sku) return;
    setSincronizando(true);
    setMensaje(null);
    try {
      const r = await fetch("/api/shipping-v2/shopify/sincronizar", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ accion: "aplicar", sku }) });
      const j = await r.json().catch(() => ({}));
      if (!r.ok || !j?.success) throw new Error(j?.error || "No se pudo sincronizar.");
      const res = j.data?.resultados?.[0] as { ok: boolean; cambios: string[]; omitido?: string; error?: string; avisos: string[] } | undefined;
      if (!res) throw new Error("Sin respuesta.");
      if (!res.ok) setMensaje({ texto: res.error ?? "No se pudo sincronizar.", error: true });
      else if (res.omitido) setMensaje({ texto: res.omitido });
      else setMensaje({ texto: res.cambios.length ? res.cambios.join(" · ") : res.avisos[0] ?? "Ya estaba igual que el portal." });
      setVersion((v) => v + 1);
    } catch (e) {
      setMensaje({ texto: e instanceof Error ? e.message : "No se pudo sincronizar.", error: true });
    } finally {
      setSincronizando(false);
    }
  }
  const retirado = p.estado === "Retirado";
  const detalle = retirado
    ? [quienCuando(p.publicadoPor, p.fechaPublicado), p.retiradoPor || p.fechaRetirado ? `retiró ${quienCuando(p.retiradoPor, p.fechaRetirado)}` : ""].filter(Boolean).join(" → ")
    : quienCuando(p.publicadoPor, p.fechaPublicado);
  const urlAdmin = datos?.urlAdmin || p.shopify?.urlAdmin;
  return (
    <li className="px-3 py-1.5 animate-[sg-entrada_160ms_ease-out]">
      {/* Rediseño (26-oct): dos líneas, para la columna angosta de la derecha. */}
      <div className="flex items-center gap-2">
        <span className={`flex min-w-0 flex-1 items-center gap-1.5 text-[12.5px] font-semibold ${retirado ? "text-[#8F908A]" : "text-[#E6E6E1]"}`}>
          <span className={`h-2 w-2 shrink-0 rounded-full ${COLOR_CANAL[p.canal] ?? "bg-[#8F908A]"} ${retirado ? "opacity-40" : ""}`} aria-hidden="true" />
          <span className="truncate">{p.canal}</span>
          {p.alcance === "Unidad" ? <span className="shrink-0 text-[10.5px] font-medium text-[#8F908A]" title="Anuncio aparte, solo de esta unidad">· esta unidad</span> : null}
        </span>
        {p.shopify && (vinculado || !retirado) ? (
          <ChipShopify p={p} sku={sku} cargando={cargando} datos={datos} />
        ) : (
          <span className={`inline-flex shrink-0 items-center whitespace-nowrap rounded-full border px-2 py-px text-[10.5px] font-semibold ${TONO_ESTADO[p.estado]}`}>{p.estado}</span>
        )}
      </div>
      <div className="mt-0.5 flex min-w-0 items-center gap-2 pl-3.5 text-[11.5px] text-[#8F908A]">
        <span className="min-w-0 truncate" title={p.origen === "casilla" ? "Marcado en Recepción, antes del gestor de publicaciones" : detalle}>
          {detalle || (p.origen === "casilla" ? "Marcado en Recepción" : vinculado ? "" : "Sin fecha")}
        </span>
        {vinculado ? <DetalleShopify datos={datos} sku={sku} /> : null}
        <span className="ml-auto flex shrink-0 items-center gap-2">
          {vinculado && sku ? (
            <button type="button" onClick={sincronizar} disabled={sincronizando} className="text-[#D7FF4F] disabled:opacity-50" title="Sincronizar: dejar precio y stock de Shopify igual que el portal">
              {sincronizando ? <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" /> : <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />}
              <span className="sr-only">Sincronizar con Shopify</span>
            </button>
          ) : null}
          {vinculado && urlAdmin ? (
            <a href={urlAdmin} target="_blank" rel="noreferrer" className="text-[#D7FF4F] hover:underline" title="Editar en Shopify">
              <SquarePen className="h-3.5 w-3.5" aria-hidden="true" />
              <span className="sr-only">Editar en Shopify</span>
            </a>
          ) : null}
          {p.enlace ? (
            <a href={p.enlace} target="_blank" rel="noreferrer" className="text-[#D7FF4F] hover:underline" title="Abrir el anuncio">
              <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
              <span className="sr-only">Abrir el anuncio</span>
            </a>
          ) : null}
        </span>
      </div>
      {mensaje ? (
        <p className={`mt-0.5 pl-3.5 text-[11px] animate-[sg-entrada_160ms_ease-out] ${mensaje.error ? "text-[#FF9C9C]" : "text-[#9FEFB3]"}`}>{mensaje.texto}</p>
      ) : null}
    </li>
  );
}

export function FichaPublicaciones({ publicaciones, sku }: { publicaciones: readonly FichaPublicacion[]; sku?: string }) {
  const [todas, setTodas] = useState(false);
  const vigentes = publicaciones.filter((p) => p.estado === "Publicado" || p.estado === "Por retirar").length;
  const lista = todas ? publicaciones : publicaciones.slice(0, VISIBLES);
  const ocultas = publicaciones.length - lista.length;

  return (
    <section className="overflow-hidden rounded-lg border border-[#2E2F28] bg-[#171814]">
      <h2 className="flex items-center gap-2 border-b border-[#2E2F28] bg-[#1A1B17] px-3 py-1.5 text-[10.5px] font-bold uppercase tracking-wide text-[#8F908A]">
        <Megaphone className="h-3.5 w-3.5" aria-hidden="true" />
        Publicaciones
        {publicaciones.length ? (
          <span className="font-semibold normal-case tracking-normal text-[#6F706B]">
            {vigentes} vigente{vigentes === 1 ? "" : "s"}
            {publicaciones.length > vigentes ? ` · ${publicaciones.length - vigentes} en historial` : ""}
          </span>
        ) : null}
      </h2>
      {!publicaciones.length ? (
        <p className="px-3 py-2 text-[12.5px] text-[#8F908A]">Sin publicar en ningún canal.</p>
      ) : (
        <ol className="divide-y divide-[#24251F]">
          {lista.map((p) => <Fila key={p.id} p={p} sku={sku} />)}
        </ol>
      )}
      {ocultas > 0 || todas ? (
        <button
          type="button"
          onClick={() => setTodas((v) => !v)}
          className="flex w-full items-center justify-center gap-1 border-t border-[#24251F] py-1 text-[11.5px] font-semibold text-[#8F908A] transition hover:text-[#D7FF4F]"
        >
          {todas ? "Ver menos" : `Ver ${ocultas} más`}
          <ChevronDown className={`h-3.5 w-3.5 transition ${todas ? "rotate-180" : ""}`} aria-hidden="true" />
        </button>
      ) : null}
    </section>
  );
}
