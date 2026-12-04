import "server-only";

// Shopify etapa 2 (30-nov-2026): sincronización portal → Shopify de PRECIO y
// STOCK (sucursal Otavalo), solo de los SKU vinculados. Las reglas viven en
// sincronizar.ts (puro, con pruebas); aquí solo se lee y se escribe.
//
// Tres formas de dispararla:
//   1. "Sincronizar" en la ficha (un SKU) — cualquier persona que publica.
//   2. Anuncios → Shopify → Sincronizar: ver diferencias y aplicarlas
//      (Administrador), de 10 en 10 desde la pantalla.
//   3. Automática (cron diario) — SOLO si un Administrador la encendió
//      ("Configuración del portal", clave "shopify").
// Nunca pisa una venta de la web: el stock se fija con "si todavía tienes N".

import { leerConfiguracion, guardarConfiguracion } from "@/lib/configuracion/airtable";
import {
  getShippingV2PublicacionesShopify,
  getShippingV2RegistrosParaShopify,
  marcarSincronizadoShopifyShippingV2,
} from "@/lib/shipping-v2/airtable";
import type { Publicacion } from "@/lib/shipping-v2/publicaciones";
import {
  activarEnTiendaShopify,
  actualizarVariantesShopify,
  archivarProductoShopify,
  fijarStockShopify,
  leerCatalogoShopify,
  leerInventariosShopify,
  leerProductoShopify,
  type ProductoShopify,
} from "./catalogo";
import { estadoEnElCanal, normalizarSku } from "./reglas";
import { saldosPorRegistro } from "@/lib/shipping-v2/kardex";
import { leerMovimientosDeRegistros } from "@/lib/shipping-v2/kardex-registro";
import { cuentaParaShopify, describirCambios, hayCambios, planSincronizacion, type PlanSincronizacion, type RegistroPortalShopify, type VinculoParaSincronizar } from "./sincronizar";

// ─── Ajustes (interruptor de la automática) ─────────────────────────────────

const CLAVE = "shopify";

export type AjustesShopify = {
  sincronizacionAutomatica: boolean;
  ultima?: { en: string; cambios: number; errores: number; origen: string };
};

export type AjustesShopifyAdmin = AjustesShopify & { actualizadoPor: string; actualizadoEn: string };

function leerAjustes(valor: unknown): AjustesShopify {
  const v = (valor && typeof valor === "object" ? valor : {}) as Partial<AjustesShopify>;
  return { sincronizacionAutomatica: v.sincronizacionAutomatica === true, ...(v.ultima ? { ultima: v.ultima } : {}) };
}

export async function ajustesShopify(): Promise<AjustesShopifyAdmin> {
  const r = await leerConfiguracion(CLAVE);
  return { ...leerAjustes(r.valor), actualizadoPor: r.actualizadoPor, actualizadoEn: r.actualizadoEn };
}

async function guardarAjustes(cambio: Partial<AjustesShopify>, por: string, nota?: string) {
  const r = await leerConfiguracion(CLAVE);
  const valor = { ...leerAjustes(r.valor), ...cambio };
  const fecha = new Date().toLocaleString("es-EC", { timeZone: "America/Guayaquil" });
  const historial = nota ? [`${fecha} · ${por} · ${nota}`, ...r.historial.split("\n").filter(Boolean)].slice(0, 50).join("\n") : r.historial;
  await guardarConfiguracion({ id: r.id, clave: CLAVE, valor, por, historial });
}

export async function cambiarSincronizacionAutomatica(encendida: boolean, por: string) {
  await guardarAjustes({ sincronizacionAutomatica: encendida }, por, encendida ? "Encendió la sincronización automática" : "Apagó la sincronización automática");
  return ajustesShopify();
}

// ─── Planes ──────────────────────────────────────────────────────────────────

function vinculados(publicaciones: Publicacion[], skus?: string[]) {
  const filtro = skus ? new Set(skus.map(normalizarSku)) : null;
  return publicaciones.filter((p) => p.alcance === "Producto" && p.idCanal && (p.variantesIdCanal?.length ?? 0) > 0 && (!filtro || filtro.has(normalizarSku(p.sku))));
}

async function armarPlanes(publicaciones: Publicacion[], registros: RegistroPortalShopify[], productos: Map<string, ProductoShopify | null>): Promise<PlanSincronizacion[]> {
  const inventarioIds = publicaciones.flatMap((p) => {
    const producto = productos.get(p.idCanal ?? "");
    return (producto?.variantes ?? []).filter((v) => p.variantesIdCanal?.includes(v.id)).map((v) => v.inventarioId);
  });
  const skusVinculados = new Set(publicaciones.map((p) => normalizarSku(p.sku)));
  const porSku = new Map<string, RegistroPortalShopify[]>();
  for (const r of registros) if (skusVinculados.has(r.sku)) porSku.set(r.sku, [...(porSku.get(r.sku) ?? []), r]);
  // El Kardex audita la cantidad: se lee el saldo de cada registro que aporta stock (por registro,
  // nunca por SKU, así un movimiento de un registro borrado no suma). Si la lectura falla, la
  // sincronización falla: jamás se interpreta como stock 0.
  const contados = [...porSku.values()].flat().filter(cuentaParaShopify).map((r) => r.id);
  const [inventarios, movimientos] = await Promise.all([leerInventariosShopify(inventarioIds), leerMovimientosDeRegistros(contados)]);
  const saldos = new Map<string, number>([...saldosPorRegistro(movimientos)].map(([id, s]) => [id, s.cantidad]));

  return publicaciones.map((p) => {
    const producto = productos.get(p.idCanal ?? "") ?? null;
    const sku = normalizarSku(p.sku);
    if (!producto) {
      return { sku, publicacionId: p.id, productoId: p.idCanal ?? "", omitido: "El producto ya no existe en Shopify: desvincúlalo.", portal: { stock: 0, precio: null }, shopify: { stock: null, precio: null }, avisos: [] };
    }
    const vinculo: VinculoParaSincronizar = {
      sku,
      publicacionId: p.id,
      productoId: producto.id,
      estadoProducto: producto.estado,
      variantes: producto.variantes
        .filter((v) => p.variantesIdCanal?.includes(v.id))
        .map((v) => ({
          id: v.id,
          inventarioId: v.inventarioId,
          precio: v.precio,
          vendeSinStock: v.vendeSinStock,
          controlaStock: v.controlaStock,
          enTienda: inventarios.get(v.inventarioId)?.enTienda ?? null,
          comprometidas: inventarios.get(v.inventarioId)?.comprometidas ?? 0,
          enOtras: inventarios.get(v.inventarioId)?.enOtras ?? 0,
        })),
    };
    return planSincronizacion(vinculo, porSku.get(sku) ?? [], saldos);
  });
}

export type PlanParaPantalla = PlanSincronizacion & { cambios: string[]; nombre?: string };

/** Diferencias de TODOS los SKU vinculados (o de algunos). No escribe nada. */
export async function diferenciasShopify(opciones: { skus?: string[]; fresco?: boolean } = {}): Promise<PlanParaPantalla[]> {
  const publicaciones = vinculados(await getShippingV2PublicacionesShopify(), opciones.skus);
  if (!publicaciones.length) return [];
  const [registros, catalogo] = await Promise.all([
    getShippingV2RegistrosParaShopify(opciones.skus),
    leerCatalogoShopify({ fresco: opciones.fresco }),
  ]);
  const porId = new Map<string, ProductoShopify | null>(catalogo.map((p) => [p.id, p]));
  const planes = await armarPlanes(publicaciones, registros, porId);
  const titulos = new Map(publicaciones.map((p) => [normalizarSku(p.sku), p.titulo]));
  return planes.map((p) => ({ ...p, cambios: describirCambios(p), nombre: titulos.get(p.sku) }));
}

// ─── Aplicar ─────────────────────────────────────────────────────────────────

export type ResultadoSincronizacion = { sku: string; ok: boolean; cambios: string[]; omitido?: string; error?: string; avisos: string[] };

async function aplicarPlan(plan: PlanSincronizacion): Promise<ResultadoSincronizacion> {
  const cambios = describirCambios(plan);
  if (plan.omitido) return { sku: plan.sku, ok: true, cambios: [], omitido: plan.omitido, avisos: plan.avisos };
  if (!hayCambios(plan)) return { sku: plan.sku, ok: true, cambios: [], avisos: plan.avisos };
  try {
    if (plan.precio || plan.bloquearSinStock) {
      const id = plan.precio?.varianteId ?? plan.bloquearSinStock!.varianteId;
      await actualizarVariantesShopify(plan.productoId, [{ id, precio: plan.precio?.a, bloquearSinStock: Boolean(plan.bloquearSinStock) }]);
    }
    let aviso: string | undefined;
    if (plan.stock) {
      if (plan.stock.activar) await activarEnTiendaShopify(plan.stock.inventarioId, plan.stock.a);
      else if ((await fijarStockShopify(plan.stock.inventarioId, plan.stock.de ?? 0, plan.stock.a)) === "cambio_en_shopify") {
        aviso = "El stock cambió en Shopify mientras tanto (¿una venta en la web?): se vuelve a calcular en la próxima pasada.";
      }
    }
    return { sku: plan.sku, ok: true, cambios: aviso ? cambios.filter((c) => !c.startsWith("Stock")) : cambios, avisos: aviso ? [...plan.avisos, aviso] : plan.avisos };
  } catch (error) {
    return { sku: plan.sku, ok: false, cambios: [], error: error instanceof Error ? error.message : "Error inesperado", avisos: plan.avisos };
  }
}

/** Sincroniza estos SKU ahora (lee Shopify al momento, no del caché). */
export async function sincronizarSkusShopify(skus: string[], opciones: { por: string; origen: string }): Promise<ResultadoSincronizacion[]> {
  const lista = Array.from(new Set(skus.map(normalizarSku).filter(Boolean))).slice(0, 25);
  const publicaciones = vinculados(await getShippingV2PublicacionesShopify(), lista);
  const faltan = lista.filter((s) => !publicaciones.some((p) => normalizarSku(p.sku) === s));
  const productos = new Map<string, ProductoShopify | null>();
  for (const id of new Set(publicaciones.map((p) => p.idCanal ?? ""))) productos.set(id, await leerProductoShopify(id));
  const planes = await armarPlanes(publicaciones, await getShippingV2RegistrosParaShopify(lista), productos);

  const resultados: ResultadoSincronizacion[] = faltan.map((sku) => ({ sku, ok: true, cambios: [], omitido: "No está vinculado con Shopify.", avisos: [] }));
  for (const plan of planes) resultados.push(await aplicarPlan(plan));

  // Lo que se ve ahora en Shopify queda anotado en el anuncio (estado y precio publicado).
  const anotar = planes
    .filter((p) => !p.omitido && productos.get(p.productoId))
    .map((p) => {
      const producto = productos.get(p.productoId)!;
      const r = resultados.find((x) => x.sku === p.sku);
      return { publicacionId: p.publicacionId, estadoCanal: estadoEnElCanal({ status: producto.estado, enTiendaOnline: producto.enTiendaOnline }), precio: r?.ok && p.precio ? p.precio.a : undefined };
    });
  if (anotar.length) await marcarSincronizadoShopifyShippingV2(anotar).catch((e) => console.warn("[shopify] no se anotó la revisión:", e instanceof Error ? e.message : e));

  const conCambios = resultados.filter((r) => r.cambios.length).length;
  const errores = resultados.filter((r) => !r.ok).length;
  if (conCambios || errores) {
    await guardarAjustes({ ultima: { en: new Date().toISOString(), cambios: conCambios, errores, origen: opciones.origen } }, opciones.por).catch(() => undefined);
  }
  return resultados;
}

/** Cron: si la automática está encendida, aplica las diferencias dentro del tiempo disponible. */
export async function sincronizacionAutomaticaShopify(limiteMs = 45_000): Promise<{ encendida: boolean; revisados: number; aplicados: number; errores: number }> {
  const inicio = Date.now();
  const ajustes = await ajustesShopify();
  if (!ajustes.sincronizacionAutomatica) return { encendida: false, revisados: 0, aplicados: 0, errores: 0 };
  const planes = await diferenciasShopify({ fresco: true });
  const pendientes = planes.filter(hayCambios).map((p) => p.sku);
  let aplicados = 0;
  let errores = 0;
  for (let i = 0; i < pendientes.length && Date.now() - inicio < limiteMs; i += 10) {
    const r = await sincronizarSkusShopify(pendientes.slice(i, i + 10), { por: "Sincronización automática", origen: "automática" });
    aplicados += r.filter((x) => x.cambios.length).length;
    errores += r.filter((x) => !x.ok).length;
  }
  return { encendida: true, revisados: planes.length, aplicados, errores };
}

// ─── Archivar en Shopify ("No están en el portal") ──────────────────────────

export async function archivarEnShopify(productoId: string): Promise<void> {
  const producto = await leerProductoShopify(productoId);
  if (!producto) throw new Error("Ese producto ya no existe en Shopify.");
  if (producto.estado === "ARCHIVED") return;
  // Solo lo que NO está vinculado con el portal: lo vinculado se maneja desde el portal.
  const vinculado = (await getShippingV2PublicacionesShopify()).find((p) => p.idCanal === producto.id);
  if (vinculado) throw new Error(`Está vinculado con ${vinculado.sku}: no se archiva desde aquí.`);
  await archivarProductoShopify(producto.id);
}
