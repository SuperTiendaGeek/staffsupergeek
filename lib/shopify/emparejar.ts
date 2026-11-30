// Shopify ↔ portal: emparejar cada variante de Shopify con su SKU del portal
// (30-nov-2026). Puro, sin red; pruebas en __tests__/emparejar.test.ts.
//
// Muchos productos de Shopify tienen un SKU distinto al del portal. Por eso:
//   1. SKU igual al del portal (o a uno de sus "SKUs anteriores") → seguro,
//      salvo que el título no se parezca en nada (entonces se revisa).
//   2. Título igual al de su anuncio de Shopify en el gestor, o al nombre del
//      artículo → seguro si no hay otro igual de bueno.
//   3. Título parecido: tokens con peso (los códigos de modelo como
//      "i7-10810u" o "mst30c2hhpd" pesan más; las palabras comunes en el
//      catálogo, menos), con castigo si los códigos o las capacidades
//      (8GB/16GB…) no coinciden, y un ajuste por precio.
// Nada se vincula solo: lo "seguro" lo confirma una persona (en bloque) y lo
// demás se revisa uno por uno. Un SKU del portal va con UN solo producto de
// Shopify, pero puede cubrir varias de sus variantes (30-nov: ACC-000142 es un
// solo artículo en el portal y en Shopify tiene 5 colores).

import { normalizarSku } from "./reglas";

export type ProductoPortal = {
  sku: string;
  /** Nombre principal (el de una unidad a la venta, o el primero). */
  nombre: string;
  /** Todos los textos que lo describen: nombres de sus unidades y títulos de sus anuncios (todos los canales). */
  textos: string[];
  /** Título de su anuncio de Shopify en el gestor, si existe. */
  tituloShopify?: string;
  skusAnteriores: string[];
  skusProveedor: string[];
  precio: number | null;
  /** Unidades a la venta en el portal. */
  stock: number;
  categoria: string;
};

export type VarianteParaEmparejar = {
  productoId: string;
  varianteId: string;
  /** Título del producto (+ " · variante" si tiene varias). */
  titulo: string;
  sku: string;
  precio: number | null;
};

export type VinculoExistente = { sku: string; productoId: string; varianteId: string };

export type MotivoCandidato = "sku" | "sku_anterior" | "sku_proveedor" | "titulo_igual" | "titulo_parecido";

export type Candidato = {
  sku: string;
  puntaje: number;
  motivo: MotivoCandidato;
  nombre: string;
  precio: number | null;
  stock: number;
};

export type EstadoEmparejamiento = "vinculado" | "seguro" | "revisar" | "sin_candidato";

export type ResultadoEmparejamiento = {
  productoId: string;
  varianteId: string;
  estado: EstadoEmparejamiento;
  /** SKU del portal con el que ya está vinculada. */
  vinculadoA?: string;
  candidatos: Candidato[];
  /** El SKU de Shopify ya es el del portal (del vínculo o del mejor candidato). */
  skuCorrecto: boolean;
  aviso?: string;
};

export const PUNTAJE = {
  sku: 1,
  sku_anterior: 0.97,
  titulo_igual_shopify: 0.96,
  titulo_igual: 0.93,
  sku_proveedor: 0.85,
  /** Un parecido por título nunca pasa de aquí. */
  maximoParecido: 0.92,
  /** Desde aquí un parecido puede ser "seguro". */
  seguroParecido: 0.88,
  /** Ventaja mínima sobre el segundo para ser "seguro". */
  ventaja: 0.08,
  /** Debajo de esto no se muestra como candidato. */
  minimo: 0.42,
  /** Un SKU igual con un título que no se parece ni esto se revisa (hay SKU de Shopify mal puestos). */
  tituloMinimoConSku: 0.3,
} as const;

// ─── Texto → tokens con peso ─────────────────────────────────────────────────

const VACIAS = new Set([
  "de", "del", "la", "las", "el", "los", "y", "e", "con", "para", "por", "en", "sin", "a", "al", "c", "s", "un", "una", "o", "u",
  "tipo", "usado", "usada", "usados", "usadas", "nuevo", "nueva", "nuevos", "original", "originales", "genuine", "generico", "generica",
  "the", "for", "with", "and", "of",
]);

const UNIDADES = "gb|tb|mb|ghz|mhz|w|wh|mah|hz|v|a|mm|cm|in|pulgadas";

export function normalizarTexto(texto: string): string {
  return String(texto ?? "")
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/["”″“']/g, " ")
    .replace(new RegExp(`(\\d+(?:[.,]\\d+)?)\\s+(${UNIDADES})\\b`, "g"), "$1$2")
    .replace(/(\d),(\d)/g, "$1.$2")
    .replace(/\s+/g, " ")
    .trim();
}

function esCodigo(t: string) {
  return t.length >= 4 && /\d/.test(t) && /[a-z]/.test(t) && !esCapacidad(t);
}

function esCapacidad(t: string) {
  return new RegExp(`^\\d+(?:\\.\\d+)?(${UNIDADES})$`).test(t);
}

/** Tokens únicos de un texto. Los códigos con guion se guardan también juntos ("i7-10810u" → i7, 10810u, i710810u). */
export function tokens(texto: string): string[] {
  const n = normalizarTexto(texto);
  const salida = new Set<string>();
  for (const crudo of n.split(/[^a-z0-9.]+/)) {
    const t = crudo.replace(/^\.+|\.+$/g, "");
    if (t && !VACIAS.has(t)) salida.add(t);
  }
  for (const m of n.matchAll(/[a-z0-9]+(?:[-_/.][a-z0-9]+)+/g)) {
    if (!/\d/.test(m[0])) continue;
    const junto = m[0].replace(/[-_/.]/g, "");
    if (junto.length >= 4) salida.add(junto);
  }
  return Array.from(salida);
}

function factorTipo(t: string) {
  if (esCodigo(t)) return 2.5;
  if (/^\d{3,}$/.test(t)) return 1.8;
  if (esCapacidad(t)) return 1.2;
  if (t.length <= 2) return 0.4;
  return 1;
}

type TextoPreparado = { normal: string; tokens: Set<string>; peso: number; codigos: Set<string>; capacidades: Set<string> };

function preparar(texto: string, peso: (t: string) => number): TextoPreparado {
  const lista = tokens(texto);
  return {
    normal: normalizarTexto(texto).replace(/[^a-z0-9]+/g, " ").trim(),
    tokens: new Set(lista),
    peso: lista.reduce((s, t) => s + peso(t), 0),
    codigos: new Set(lista.filter(esCodigo)),
    capacidades: new Set(lista.filter(esCapacidad)),
  };
}

/** Códigos y números largos que pueden coincidir en parte ("8km5j" ⊂ "cn-08km5j", "7480" ⊂ "e7480"). */
function comparableEnParte(t: string) {
  return t.length >= 4 && /\d/.test(t) && !esCapacidad(t);
}

/** Parecido 0..1 entre dos textos ya preparados (sin precio). */
function parecido(a: TextoPreparado, b: TextoPreparado, peso: (t: string) => number): number {
  if (!a.peso || !b.peso) return 0;
  let comun = 0;
  for (const t of a.tokens) if (b.tokens.has(t)) comun += peso(t);
  // Coincidencia parcial de códigos de parte: los proveedores les agregan prefijos ("CN-0", "E").
  let codigoEnParte = false;
  const usados = new Set<string>();
  for (const t of a.tokens) {
    if (b.tokens.has(t) || !comparableEnParte(t)) continue;
    for (const u of b.tokens) {
      if (a.tokens.has(u) || usados.has(u) || !comparableEnParte(u) || !(u.includes(t) || t.includes(u))) continue;
      comun += 0.8 * Math.min(peso(t), peso(u));
      usados.add(u);
      if (esCodigo(t) || esCodigo(u)) codigoEnParte = true;
      break;
    }
  }
  if (!comun) return 0;
  const dice = Math.min(1, (2 * comun) / (a.peso + b.peso));
  const cobertura = Math.min(1, comun / Math.min(a.peso, b.peso));
  let s = 0.6 * dice + 0.4 * cobertura;
  if (a.codigos.size && b.codigos.size && !codigoEnParte && ![...a.codigos].some((c) => b.codigos.has(c))) s *= 0.7;
  if (a.capacidades.size && b.capacidades.size) {
    const distintas = [...a.capacidades].some((c) => !b.capacidades.has(c)) || [...b.capacidades].some((c) => !a.capacidades.has(c));
    if (distintas) s *= 0.85;
  }
  return Math.min(1, s);
}

function ajustePrecio(a: number | null, b: number | null) {
  if (!(a && a > 0 && b && b > 0)) return 0;
  const r = Math.min(a, b) / Math.max(a, b);
  if (r >= 0.9) return 0.04;
  if (r < 0.5) return -0.08;
  return 0;
}

/** Parecido de dos títulos sueltos (para pruebas y para la búsqueda manual). */
export function parecidoTitulos(a: string, b: string): number {
  const peso = (t: string) => factorTipo(t);
  return parecido(preparar(a, peso), preparar(b, peso), peso);
}

// ─── Emparejar ───────────────────────────────────────────────────────────────

function redondear(n: number) {
  return Math.round(n * 1000) / 1000;
}

export function emparejarCatalogo(
  variantes: VarianteParaEmparejar[],
  productos: ProductoPortal[],
  vinculos: VinculoExistente[]
): ResultadoEmparejamiento[] {
  // Peso de cada token: tipo × rareza en el catálogo del portal.
  const df = new Map<string, number>();
  const tokensDe = productos.map((p) => new Set([p.nombre, ...p.textos, p.tituloShopify ?? ""].flatMap((t) => tokens(t))));
  for (const set of tokensDe) for (const t of set) df.set(t, (df.get(t) ?? 0) + 1);
  const total = Math.max(1, productos.length);
  const peso = (t: string) => factorTipo(t) * Math.log(1 + total / (1 + (df.get(t) ?? 0)));

  const porSku = new Map<string, ProductoPortal>();
  const porSkuAnterior = new Map<string, string>();
  const porSkuProveedor = new Map<string, string[]>();
  for (const p of productos) {
    const sku = normalizarSku(p.sku);
    if (!sku) continue;
    porSku.set(sku, p);
    for (const s of p.skusAnteriores) if (normalizarSku(s)) porSkuAnterior.set(normalizarSku(s), sku);
    for (const s of p.skusProveedor) {
      const k = normalizarSku(s);
      if (k.length >= 4) porSkuProveedor.set(k, [...(porSkuProveedor.get(k) ?? []), sku]);
    }
  }

  const preparados = productos.map((p) => ({
    producto: p,
    sku: normalizarSku(p.sku),
    shopify: p.tituloShopify ? preparar(p.tituloShopify, peso) : null,
    textos: Array.from(new Set([p.nombre, ...p.textos].map((t) => String(t ?? "").trim()).filter(Boolean))).map((t) => preparar(t, peso)),
  }));
  const indice = new Map<string, number[]>();
  preparados.forEach((p, i) => {
    for (const t of tokensDe[i]) {
      if (factorTipo(t) < 1) continue;
      const lista = indice.get(t);
      if (lista) lista.push(i);
      else indice.set(t, [i]);
    }
  });

  const vinculoDeVariante = new Map(vinculos.map((v) => [v.varianteId, normalizarSku(v.sku)]));
  const productoDeSku = new Map(vinculos.map((v) => [normalizarSku(v.sku), v.productoId]));

  const resultados: ResultadoEmparejamiento[] = variantes.map((v) => {
    const skuShopify = normalizarSku(v.sku);
    const vinculado = vinculoDeVariante.get(v.varianteId);
    if (vinculado) {
      return { productoId: v.productoId, varianteId: v.varianteId, estado: "vinculado", vinculadoA: vinculado, candidatos: [], skuCorrecto: skuShopify === vinculado };
    }

    const titulo = preparar(v.titulo, peso);
    const mejores = new Map<string, Candidato & { parecidoTitulo: number }>();
    const proponer = (sku: string, puntaje: number, motivo: MotivoCandidato, parecidoTitulo: number) => {
      const p = porSku.get(sku);
      if (!p) return;
      const otro = productoDeSku.get(sku);
      if (otro && otro !== v.productoId) return; // ese SKU ya está vinculado a OTRO producto de Shopify
      const actual = mejores.get(sku);
      if (actual && actual.puntaje >= puntaje) {
        actual.parecidoTitulo = Math.max(actual.parecidoTitulo, parecidoTitulo);
        return;
      }
      mejores.set(sku, { sku, puntaje: redondear(puntaje), motivo, nombre: p.nombre, precio: p.precio, stock: p.stock, parecidoTitulo: Math.max(parecidoTitulo, actual?.parecidoTitulo ?? 0) });
    };

    // Por título (también da el "parecidoTitulo" que vigila a los SKU iguales).
    const vistos = new Set<number>();
    for (const t of titulo.tokens) for (const i of indice.get(t) ?? []) vistos.add(i);
    const parecidoPorSku = new Map<string, number>();
    for (const i of vistos) {
      const p = preparados[i];
      let mejor = 0;
      let motivo: MotivoCandidato = "titulo_parecido";
      let puntaje = 0;
      if (p.shopify && p.shopify.normal && p.shopify.normal === titulo.normal) {
        mejor = 1; motivo = "titulo_igual"; puntaje = PUNTAJE.titulo_igual_shopify;
      } else if (p.textos.some((x) => x.normal && x.normal === titulo.normal)) {
        mejor = 1; motivo = "titulo_igual"; puntaje = PUNTAJE.titulo_igual;
      } else {
        for (const x of [p.shopify, ...p.textos]) if (x) mejor = Math.max(mejor, parecido(titulo, x, peso));
        puntaje = Math.min(PUNTAJE.maximoParecido, mejor + ajustePrecio(v.precio, p.producto.precio));
      }
      parecidoPorSku.set(p.sku, mejor);
      if (puntaje >= PUNTAJE.minimo) proponer(p.sku, puntaje, motivo, mejor);
    }

    // Por SKU.
    if (skuShopify) {
      if (porSku.has(skuShopify)) proponer(skuShopify, PUNTAJE.sku, "sku", parecidoPorSku.get(skuShopify) ?? 0);
      const anterior = porSkuAnterior.get(skuShopify);
      if (anterior) proponer(anterior, PUNTAJE.sku_anterior, "sku_anterior", parecidoPorSku.get(anterior) ?? 0);
      // El SKU de proveedor suele ser un número corto que choca con números viejos de Shopify:
      // solo cuenta si el título también se parece.
      const proveedor = porSkuProveedor.get(skuShopify);
      if (proveedor?.length === 1 && (parecidoPorSku.get(proveedor[0]) ?? 0) >= PUNTAJE.tituloMinimoConSku) {
        proponer(proveedor[0], PUNTAJE.sku_proveedor, "sku_proveedor", parecidoPorSku.get(proveedor[0]) ?? 0);
      }
    }

    const ordenados = [...mejores.values()].sort((a, b) => b.puntaje - a.puntaje || b.stock - a.stock || a.sku.localeCompare(b.sku));
    const candidatos = ordenados.slice(0, 3).map(({ parecidoTitulo: _p, ...c }) => c);
    const [primero, segundo] = ordenados;
    if (!primero) return { productoId: v.productoId, varianteId: v.varianteId, estado: "sin_candidato", candidatos: [], skuCorrecto: false };

    let estado: EstadoEmparejamiento = "revisar";
    let aviso: string | undefined;
    const ventaja = primero.puntaje - (segundo?.puntaje ?? 0);
    if (primero.motivo === "sku" || primero.motivo === "sku_anterior") {
      if (primero.parecidoTitulo >= PUNTAJE.tituloMinimoConSku) estado = "seguro";
      else aviso = "El SKU coincide, pero el título no se parece.";
    } else if (primero.motivo === "titulo_igual" || primero.puntaje >= PUNTAJE.seguroParecido) {
      if (ventaja >= PUNTAJE.ventaja) estado = "seguro";
      else aviso = "Hay otro artículo igual de parecido.";
    }
    return { productoId: v.productoId, varianteId: v.varianteId, estado, candidatos, skuCorrecto: skuShopify === primero.sku, ...(aviso ? { aviso } : {}) };
  });

  // Un SKU del portal va con UN producto de Shopify (sus variantes sí pueden compartirlo):
  // si dos productos distintos apuntan "seguros" al mismo SKU, se revisan.
  const seguras = new Map<string, ResultadoEmparejamiento[]>();
  for (const r of resultados) if (r.estado === "seguro") seguras.set(r.candidatos[0].sku, [...(seguras.get(r.candidatos[0].sku) ?? []), r]);
  for (const lista of seguras.values()) {
    if (new Set(lista.map((r) => r.productoId)).size < 2) continue;
    for (const r of lista) {
      r.estado = "revisar";
      r.aviso = "Otro producto de Shopify apunta al mismo SKU.";
    }
  }
  return resultados;
}

/** Cuántas hay en cada estado (para los filtros de la pantalla). */
export function contarEstados(resultados: Pick<ResultadoEmparejamiento, "estado">[]): Record<EstadoEmparejamiento, number> {
  const c: Record<EstadoEmparejamiento, number> = { vinculado: 0, seguro: 0, revisar: 0, sin_candidato: 0 };
  for (const r of resultados) c[r.estado]++;
  return c;
}
