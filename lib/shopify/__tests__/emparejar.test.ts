/**
 * Shopify ↔ portal: emparejador por SKU y título.
 * Ejecutar: npm test shopify
 */
import { contarEstados, emparejarCatalogo, parecidoTitulos, tokens, type ProductoPortal, type VarianteParaEmparejar } from "../emparejar";

let fallos = 0;
function assert(condicion: unknown, mensaje: string) {
  if (condicion) console.log(`✓ ${mensaje}`);
  else { fallos++; console.error(`✗ ${mensaje}`); }
}

function producto(sku: string, nombre: string, extra: Partial<ProductoPortal> = {}): ProductoPortal {
  return { sku, nombre, textos: [nombre], skusAnteriores: [], skusProveedor: [], precio: null, stock: 1, categoria: "Laptop", ...extra };
}
function variante(n: number, titulo: string, sku = "", precio: number | null = null): VarianteParaEmparejar {
  return { productoId: `gid://shopify/Product/${n}`, varianteId: `gid://shopify/ProductVariant/${n}`, titulo, sku, precio };
}

// Un catálogo con ruido: artículos que se parecen entre sí.
const portal: ProductoPortal[] = [
  producto("LAP-000091", "Dell Latitude E5570 Core i5-6300U 15.6\" 1920x1080 Windows 11 Pro Laptop 128GB M.2 SSD 16GB RAM DDR4, Backlit Keyboard c/ Cargador Original", { precio: 280 }),
  producto("LAP-000127", "HP EliteBook x360 1040 G7 14\" 2in1 Touch Core i7-10810U 256GB SSD 16GB RAM Windows 11 Pro c/ cargador", {
    tituloShopify: "Laptop HP EliteBook x360 1040 G7 14\" 3K i7-10810U 16GB LPDDR4 256GB NVMe SSD WINDOWS 11 PRO", precio: 520,
  }),
  producto("LAP-000200", "Dell Latitude 5420 Core i5-1145G7 14\" 8GB RAM 256GB SSD Windows 11 Pro", { precio: 330 }),
  producto("LAP-000201", "Dell Latitude 5420 Core i5-1145G7 14\" 16GB RAM 256GB SSD Windows 11 Pro", { precio: 380 }),
  producto("ACC-000133", "Docking Station Startech MST30C2HHPD USB-C", { categoria: "Accesorio", precio: 60 }),
  producto("REP-000046", "Touchpad Original Dell Latitude 7410 – VK75D YRP61", { categoria: "Repuesto", precio: 25 }),
  producto("DES-000038", "HP ProDesk 600 G3 Mini Core i5-7500T 256GB 8GB", { skusAnteriores: ["LAP-000100"], categoria: "Desktop" }),
  producto("OTR-000010", "Mouse inalámbrico Logitech M185", { skusProveedor: ["1704"], categoria: "Otros" }),
  producto("ACC-000026", "Llaveros Super Geek 3D-Printed", { categoria: "Accesorio" }),
  producto("ACC-000027", "Llaveros Super Geek 3D-Printed", { categoria: "Accesorio" }),
];

// ─── Tokens ──────────────────────────────────────────────────────────────────
{
  const t = tokens("Laptop HP i7-10810U 16 GB 128 GB M.2 c/ cargador");
  assert(t.includes("i7") && t.includes("10810u") && t.includes("i710810u"), "los códigos con guion se guardan separados y juntos");
  assert(t.includes("16gb") && t.includes("128gb"), "\"16 GB\" y \"16GB\" son el mismo token");
  assert(!t.includes("c") && !t.includes("con"), "las palabras vacías no cuentan");
  assert(parecidoTitulos("Estuche AOC 14\"", "Estuche AOC para Laptop 14\" Negro") > 0.6, "dos títulos del mismo artículo se parecen");
  assert(parecidoTitulos("Dell Latitude 5420 i5-1145G7 8GB", "HP ProDesk 600 G3 i5-7500T 8GB") < 0.35, "artículos distintos no se parecen");
}

// ─── Casos ───────────────────────────────────────────────────────────────────
const variantes: VarianteParaEmparejar[] = [
  variante(1, "Docking Station Startech MST30C2HHPD USB-C", "ACC-000133", 60), // SKU igual
  variante(2, "Laptop HP EliteBook x360 1040 G7 14\" 3K i7-10810U 16GB LPDDR4 256GB NVMe SSD WINDOWS 11 PRO", "SG-EB1040", 520), // título = su anuncio de Shopify
  variante(3, "Laptop Dell Latitude E5570 15.6\" FHD i5-6300U 16GB DDR4 128 GB M.2 SSD WINDOWS 11 PRO c/ cargador", "E5570-01", 280), // parecido
  variante(4, "Dell Latitude 5420 14\" i5-1145G7 8GB 256GB SSD Windows 11 Pro", "", 330), // gemelo por RAM
  variante(5, "Touchpad Dell Latitude 7410 VK75D", "", 25), // parecido corto
  variante(6, "HP ProDesk 600 G3 Mini i5-7500T 256GB 8GB", "LAP-000100", null), // SKU anterior
  variante(7, "Mouse Logitech M185 inalámbrico", "1704", null), // SKU de proveedor
  variante(8, "Tarjeta de regalo SUPER GEEK $25", "GIFT-25", 25), // no existe en el portal
  variante(9, "Cable HDMI 2m", "LAP-000091", 5), // SKU igual, título sin relación
  variante(10, "Llaveros Super Geek 3D-Printed", "", 3), // hay dos artículos idénticos en el portal
];

const r = emparejarCatalogo(variantes, portal, []);
const de = (n: number) => r.find((x) => x.varianteId === `gid://shopify/ProductVariant/${n}`)!;

assert(de(1).estado === "seguro" && de(1).candidatos[0].sku === "ACC-000133" && de(1).candidatos[0].motivo === "sku", "SKU igual → seguro");
assert(de(1).skuCorrecto === true, "SKU igual → no hay que corregirlo");
assert(de(2).estado === "seguro" && de(2).candidatos[0].sku === "LAP-000127" && de(2).candidatos[0].motivo === "titulo_igual", "título igual al anuncio de Shopify → seguro");
assert(de(2).skuCorrecto === false, "con otro SKU en Shopify → hay que corregirlo");
assert(de(3).candidatos[0]?.sku === "LAP-000091", "título parecido → el candidato correcto va primero");
assert(de(4).candidatos[0]?.sku === "LAP-000200", "gemelos que difieren en la RAM: gana el de 8GB");
assert(de(4).candidatos[1]?.sku === "LAP-000201", "…y el de 16GB queda como segunda opción");
assert(de(5).candidatos[0]?.sku === "REP-000046", "título corto con el código del repuesto");
assert(de(6).estado === "seguro" && de(6).candidatos[0].sku === "DES-000038" && de(6).candidatos[0].motivo === "sku_anterior", "SKU anterior del portal → seguro");
assert(de(7).candidatos[0]?.sku === "OTR-000010", "SKU de proveedor + título → el candidato correcto");
{
  const solo = emparejarCatalogo([variante(1, "Mini PC Dell OptiPlex 9020M Core i5-4590T", "1704")], portal, [])[0];
  assert(solo.candidatos.every((c) => c.sku !== "OTR-000010"), "SKU de proveedor con un título que no se parece → no cuenta");
}
assert(de(8).estado === "sin_candidato" && de(8).candidatos.length === 0, "sin nada parecido → sin candidato");
assert(de(9).estado === "revisar" && Boolean(de(9).aviso), "SKU igual pero título sin relación → se revisa con aviso");
assert(de(10).estado === "revisar" && de(10).candidatos.length === 2, "dos artículos idénticos → se revisa (no se elige solo)");

// ─── Códigos de parte con prefijos del proveedor ─────────────────────────────
{
  const conCodigo = [...portal, producto("REP-000166", "Juego de Parlantes Internos Izquierdo y Derecho para Laptop Dell Latitude E7480 CN-08KM5J", { categoria: "Repuesto" })];
  const x = emparejarCatalogo([variante(1, "Parlantes Internos Dell 8KM5J para Latitude 7480 Izquierdo y Derecho", "REP-000166")], conCodigo, [])[0];
  assert(x.estado === "seguro", "\"8KM5J\" coincide con \"CN-08KM5J\" y \"7480\" con \"E7480\"");
}

// ─── Vínculos ya guardados ───────────────────────────────────────────────────
{
  const conVinculo = emparejarCatalogo(variantes, portal, [{ sku: "LAP-000200", productoId: "gid://shopify/Product/99", varianteId: "gid://shopify/ProductVariant/99" }]);
  const v4 = conVinculo.find((x) => x.varianteId.endsWith("/4"))!;
  assert(v4.candidatos.every((c) => c.sku !== "LAP-000200"), "un SKU ya vinculado a otra variante no se propone");

  const propio = emparejarCatalogo(variantes, portal, [{ sku: "ACC-000133", productoId: "gid://shopify/Product/1", varianteId: "gid://shopify/ProductVariant/1" }]);
  const v1 = propio.find((x) => x.varianteId.endsWith("/1"))!;
  assert(v1.estado === "vinculado" && v1.vinculadoA === "ACC-000133" && v1.skuCorrecto, "variante vinculada → estado vinculado");
}

// ─── Variantes del MISMO producto con el mismo SKU (caso ACC-000142) ─────────
{
  const conControl = [...portal, producto("ACC-000142", "Control Nexigo para Nintendo Switch", { categoria: "Accesorio", stock: 26 })];
  const colores = ["Color Galaxia", "Color Blanco", "Color Negro"].map((c, i) => ({
    productoId: "gid://shopify/Product/500", varianteId: `gid://shopify/ProductVariant/50${i}`,
    titulo: `Controles NexiGo Dual Wireless Joypad para Nintendo Switch · ${c}`, sku: "ACC-000142", precio: 25,
  }));
  const r1 = emparejarCatalogo(colores, conControl, []);
  assert(r1.every((x) => x.estado === "seguro" && x.candidatos[0].sku === "ACC-000142"), "las variantes de un mismo producto pueden compartir el SKU del portal");
  const r2 = emparejarCatalogo(colores, conControl, [{ sku: "ACC-000142", productoId: "gid://shopify/Product/500", varianteId: "gid://shopify/ProductVariant/500" }]);
  assert(r2[0].estado === "vinculado" && r2.slice(1).every((x) => x.estado === "seguro" && x.candidatos[0].sku === "ACC-000142"), "con un color ya vinculado, los demás colores del mismo producto siguen proponiendo ese SKU");
  const r3 = emparejarCatalogo([variante(9, "Control Nexigo para Nintendo Switch", "ACC-000142")], conControl, [{ sku: "ACC-000142", productoId: "gid://shopify/Product/500", varianteId: "gid://shopify/ProductVariant/500" }]);
  assert(r3[0].candidatos.every((c) => c.sku !== "ACC-000142"), "pero OTRO producto de Shopify ya no puede usar ese SKU");
}

// ─── Dos productos "seguros" hacia el mismo SKU ─────────────────────────────
{
  const dobles = emparejarCatalogo(
    [variante(1, "Docking Station Startech MST30C2HHPD USB-C", "ACC-000133"), variante(2, "Docking Station Startech MST30C2HHPD", "ACC-000133")],
    portal,
    []
  );
  assert(dobles.every((x) => x.estado === "revisar" && x.aviso?.includes("mismo SKU")), "dos productos de Shopify hacia el mismo SKU → ambos se revisan");
}

const conteo = contarEstados(r);
assert(conteo.seguro + conteo.revisar + conteo.sin_candidato + conteo.vinculado === variantes.length, "el conteo cubre todas las variantes");

if (fallos) {
  console.error(`\n${fallos} prueba(s) fallaron.`);
  process.exit(1);
}
console.log("\nEmparejador Shopify: todo bien.");
