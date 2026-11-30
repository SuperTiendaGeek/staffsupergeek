// Shopify ↔ portal: filas de la pantalla de vínculos (30-nov-2026). Puro.
//
// El emparejador trabaja por VARIANTE. La pantalla muestra una fila por
// producto de Shopify y SKU del portal: las variantes de un mismo producto que
// apuntan al mismo SKU (los 5 colores de ACC-000142) van juntas en UNA fila y
// se vinculan de una vez; las que apuntan a SKU distintos (DES-000031 y
// DES-000032 en un mismo producto) van en filas separadas.

import type { ResultadoEmparejamiento } from "./emparejar";

export type VarianteFila = {
  id: string;
  /** "" cuando es la variante única. */
  titulo: string;
  sku: string;
  precio: number | null;
  stock: number | null;
  vendeSinStock: boolean;
  inventarioId: string;
};

export type FilaAgrupada = {
  clave: string;
  productoId: string;
  titulo: string;
  /** Cuántas variantes tiene el producto en total. */
  totalVariantes: number;
  variantes: VarianteFila[];
  resultado: ResultadoEmparejamiento;
};

function claveDe(r: ResultadoEmparejamiento) {
  if (r.estado === "vinculado") return `sku:${r.vinculadoA}`;
  return r.candidatos[0] ? `sku:${r.candidatos[0].sku}` : "sin";
}

function fusionar(resultados: ResultadoEmparejamiento[], total: number): ResultadoEmparejamiento {
  const vinculadas = resultados.filter((r) => r.estado === "vinculado");
  const pendientes = resultados.filter((r) => r.estado !== "vinculado");
  const primero = resultados[0];
  if (!pendientes.length) {
    return { ...primero, estado: "vinculado", vinculadoA: vinculadas[0].vinculadoA, candidatos: [], skuCorrecto: vinculadas.every((r) => r.skuCorrecto), aviso: undefined };
  }
  const base = [...pendientes].sort((a, b) => (b.candidatos[0]?.puntaje ?? 0) - (a.candidatos[0]?.puntaje ?? 0))[0];
  const estado = pendientes.some((r) => r.estado === "revisar") ? "revisar" : base.estado;
  const aviso = pendientes.find((r) => r.aviso)?.aviso ?? (vinculadas.length ? `${vinculadas.length} de ${total} variantes ya vinculadas.` : undefined);
  return {
    ...base,
    varianteId: primero.varianteId,
    estado,
    vinculadoA: vinculadas[0]?.vinculadoA,
    skuCorrecto: resultados.every((r) => r.skuCorrecto),
    ...(aviso ? { aviso } : { aviso: undefined }),
  };
}

/** Agrupa las variantes de cada producto según el SKU del portal al que apuntan. */
export function agruparFilas(
  productos: Array<{ id: string; titulo: string; variantes: VarianteFila[] }>,
  resultadoDe: (varianteId: string) => ResultadoEmparejamiento
): FilaAgrupada[] {
  const filas: FilaAgrupada[] = [];
  for (const p of productos) {
    const grupos = new Map<string, VarianteFila[]>();
    for (const v of p.variantes) {
      const clave = claveDe(resultadoDe(v.id));
      grupos.set(clave, [...(grupos.get(clave) ?? []), v]);
    }
    for (const [clave, variantes] of grupos) {
      filas.push({
        clave: `${p.id}|${clave}`,
        productoId: p.id,
        titulo: p.titulo,
        totalVariantes: p.variantes.length,
        variantes,
        resultado: fusionar(variantes.map((v) => resultadoDe(v.id)), p.variantes.length),
      });
    }
  }
  return filas;
}
